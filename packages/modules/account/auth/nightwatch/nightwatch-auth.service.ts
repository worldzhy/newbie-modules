import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Configuration } from "openid-client";
import { Response } from "express";
import { UserStatus } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";
import { ApprovedSubnetService } from "@modules/account/modules/approved-subnet/approved-subnet.service";
import { AuditLogService } from "@modules/audit/audit-log.service";
import { AuthService } from "@modules/account/auth/auth.service";
import { inactiveAccountError } from "@modules/account/auth/inactive-account";
import { recordLoginFailure } from "@modules/account/auth/login-audit";
import { buildUiAvatarsUrl } from "@modules/account/helpers/ui-avatar";
import { LoginResult } from "@modules/account/account.interface";

const NIGHTWATCH_PLATFORM = "NIGHTWATCH";
const HTTP_TIMEOUT_MS = 10_000;

// openid-client v6 is ESM-only while newbie hosts compile to CommonJS. Keep a
// real dynamic import after TypeScript transpilation instead of turning it into
// require(), which cannot load this package in production.
const importOpenIdClient = new Function("return import('openid-client')") as () => Promise<
  typeof import("openid-client")
>;

export interface NightwatchOAuthTransaction {
  state: string;
  verifier: string;
  nonce: string;
}

interface NightwatchIdentity {
  subject: string;
  email?: string;
  emailVerified: boolean;
  displayName?: string;
}

export function parseNightwatchOAuthTransaction(value: unknown): NightwatchOAuthTransaction | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value) as Partial<NightwatchOAuthTransaction>;
    if (
      typeof parsed.state !== "string" ||
      !parsed.state ||
      typeof parsed.verifier !== "string" ||
      !parsed.verifier ||
      typeof parsed.nonce !== "string" ||
      !parsed.nonce
    ) {
      return null;
    }
    return { state: parsed.state, verifier: parsed.verifier, nonce: parsed.nonce };
  } catch {
    return null;
  }
}

/** Nightwatch OAuth relying-party adapter using Authorization Code + PKCE. */
@Injectable()
export class NightwatchAuthService {
  private readonly logger = new Logger(NightwatchAuthService.name);
  private discoveryPromise?: Promise<Configuration>;
  private openIdClientPromise?: Promise<typeof import("openid-client")>;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly approvedSubnetService: ApprovedSubnetService,
    private readonly auditLogService: AuditLogService,
    private readonly authService: AuthService,
  ) {}

  private get issuer(): string {
    return this.config.getOrThrow<string>("modules.account.nightwatchAuth.issuer").replace(/\/+$/, "");
  }

  private get clientId(): string {
    return this.config.getOrThrow<string>("modules.account.nightwatchAuth.clientId");
  }

  private get callbackURL(): string {
    return this.config.getOrThrow<string>("modules.account.nightwatchAuth.callbackURL");
  }

  async createAuthorizationRequest(): Promise<{
    authorizeUrl: string;
    transaction: NightwatchOAuthTransaction;
  }> {
    const [client, configuration] = await Promise.all([this.openIdClient(), this.discovery()]);
    const transaction = {
      state: client.randomState(),
      verifier: client.randomPKCECodeVerifier(),
      nonce: client.randomNonce(),
    };
    const codeChallenge = await client.calculatePKCECodeChallenge(transaction.verifier);
    const authorizeUrl = client.buildAuthorizationUrl(configuration, {
      redirect_uri: this.callbackURL,
      scope: "openid",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state: transaction.state,
      nonce: transaction.nonce,
    });
    return { authorizeUrl: authorizeUrl.toString(), transaction };
  }

  /** Validate the authorization code, ID Token and userinfo as one OIDC identity. */
  async exchangeCodeForIdentity(
    code: string,
    transaction: NightwatchOAuthTransaction,
  ): Promise<NightwatchIdentity | null> {
    try {
      const [client, configuration] = await Promise.all([this.openIdClient(), this.discovery()]);
      const callbackUrl = new URL(this.callbackURL);
      callbackUrl.searchParams.set("code", code);
      callbackUrl.searchParams.set("state", transaction.state);
      const tokens = await client.authorizationCodeGrant(configuration, callbackUrl, {
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
        pkceCodeVerifier: transaction.verifier,
      });
      const claims = tokens.claims();
      if (!claims?.sub) {
        this.logger.error("Nightwatch ID Token validation returned no subject.");
        return null;
      }
      const userinfo = await client.fetchUserInfo(configuration, tokens.access_token, claims.sub);
      return {
        subject: claims.sub,
        email: typeof userinfo.email === "string" && userinfo.email ? userinfo.email : undefined,
        emailVerified: userinfo.email_verified === true,
        displayName: typeof userinfo.name === "string" && userinfo.name ? userinfo.name : undefined,
      };
    } catch (error) {
      this.logger.error(`Nightwatch OAuth exchange failed: ${getErrorMessage(error)}`);
      return null;
    }
  }

  /** Resolve a local account and issue its local session through the shared exit. */
  async loginByNightwatch(params: {
    subject: string;
    email?: string;
    emailVerified?: boolean;
    displayName?: string;
    ipAddress: string;
    userAgent: string;
    response: Response;
  }): Promise<LoginResult> {
    const { subject, email, emailVerified, displayName, ipAddress, userAgent, response } = params;
    const linkedIdentity = await this.prisma.accountExternalIdentity.findUnique({
      where: { platform_externalAccountId: { platform: NIGHTWATCH_PLATFORM, externalAccountId: subject } },
      include: { user: true },
    });
    let user = linkedIdentity?.user;

    if (!user && email) {
      const existing = await this.prisma.user.findUnique({ where: { email } });
      if (existing) {
        if (emailVerified !== true) {
          await recordLoginFailure(this.auditLogService, {
            actorId: existing.id,
            ipAddress,
            userAgent,
            detail: { reason: "account_linking_required", provider: "nightwatch" },
          });
          throw new BadRequestException({
            error: "account-linking-required",
            error_description: "A verified upstream email is required before linking this existing account.",
          });
        }
        const linkedUser = await this.prisma.$transaction(async (transaction) => {
          await transaction.accountExternalIdentity.create({
            data: {
              userId: existing.id,
              platform: NIGHTWATCH_PLATFORM,
              externalAccountId: subject,
              displayName,
            },
          });
          return transaction.user.update({
            where: { id: existing.id },
            data: { name: existing.name ?? displayName ?? undefined },
          });
        });
        user = linkedUser;
      }
    }

    if (!user) {
      user = await this.prisma.$transaction(async (transaction) => {
        const created = await transaction.user.create({
          data: {
            name: displayName || null,
            uiAvatarsUrl: buildUiAvatarsUrl({ name: displayName, fallback: subject.slice(-8) }),
            email,
            status: UserStatus.PENDING_APPROVAL,
            emails: email ? { create: { email, isVerified: false } } : undefined,
          },
        });
        await transaction.accountExternalIdentity.create({
          data: {
            userId: created.id,
            platform: NIGHTWATCH_PLATFORM,
            externalAccountId: subject,
            displayName,
          },
        });
        return created;
      });
      await this.approvedSubnetService.approveNewSubnet(user.id, ipAddress);
    } else if (user.status === UserStatus.INACTIVE) {
      await recordLoginFailure(this.auditLogService, {
        actorId: user.id,
        ipAddress,
        userAgent,
        detail: { reason: "account_disabled", provider: "nightwatch" },
      });
      throw inactiveAccountError();
    } else {
      const currentUser = user!;
      await this.prisma.$transaction(async (transaction) => {
        await transaction.accountExternalIdentity.update({
          where: { platform_externalAccountId: { platform: NIGHTWATCH_PLATFORM, externalAccountId: subject } },
          data: { displayName },
        });
        await transaction.user.update({
          where: { id: currentUser.id },
          data: { name: currentUser.name ?? displayName ?? undefined },
        });
      });
    }

    const issued = await this.authService.issueLoginSession({
      ipAddress,
      userAgent,
      userId: user.id,
      response,
    });
    if ("mfaChallenge" in issued) return issued.mfaChallenge;
    return { token: issued.token, tokenExpiresInSeconds: issued.tokenExpiresInSeconds };
  }

  private openIdClient(): Promise<typeof import("openid-client")> {
    this.openIdClientPromise ??= importOpenIdClient();
    return this.openIdClientPromise;
  }

  private discovery(): Promise<Configuration> {
    this.discoveryPromise ??= this.fetchDiscovery().catch((error) => {
      this.discoveryPromise = undefined;
      throw error;
    });
    return this.discoveryPromise;
  }

  private async fetchDiscovery(): Promise<Configuration> {
    const client = await this.openIdClient();
    const issuer = new URL(this.issuer);
    const allowLocalHttp = issuer.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(issuer.hostname);
    const configuration = await client.discovery(issuer, this.clientId, undefined, undefined, {
      timeout: HTTP_TIMEOUT_MS / 1000,
      execute: [client.enableNonRepudiationChecks, ...(allowLocalHttp ? [client.allowInsecureRequests] : [])],
    });
    configuration.timeout = HTTP_TIMEOUT_MS / 1000;
    return configuration;
  }
}
