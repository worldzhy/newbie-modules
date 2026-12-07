import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash, randomBytes } from "crypto";
import { Response } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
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

export interface NightwatchOAuthTransaction {
  state: string;
  verifier: string;
  nonce: string;
}

interface NightwatchDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  jwks_uri: string;
}

interface NightwatchIdentity {
  subject: string;
  email?: string;
  displayName?: string;
}

interface NightwatchTokenEnvelope {
  data?: {
    accessToken?: string;
    idToken?: string;
  };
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

/** Nightwatch OAuth/OIDC relying-party adapter using Authorization Code + PKCE. */
@Injectable()
export class NightwatchAuthService {
  private readonly logger = new Logger(NightwatchAuthService.name);
  private discoveryPromise?: Promise<NightwatchDiscovery>;
  private remoteKeys?: { jwksUri: string; keys: ReturnType<typeof createRemoteJWKSet> };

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
    const discovery = await this.discovery();
    const transaction = {
      state: randomBytes(32).toString("base64url"),
      verifier: randomBytes(48).toString("base64url"),
      nonce: randomBytes(32).toString("base64url"),
    };
    const codeChallenge = createHash("sha256").update(transaction.verifier).digest("base64url");
    const authorizeUrl = new URL(discovery.authorization_endpoint);
    authorizeUrl.searchParams.set("client_id", this.clientId);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("redirect_uri", this.callbackURL);
    authorizeUrl.searchParams.set("scope", "openid");
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("state", transaction.state);
    authorizeUrl.searchParams.set("nonce", transaction.nonce);
    return { authorizeUrl: authorizeUrl.toString(), transaction };
  }

  /** Exchange the code and establish identity exclusively from verified OIDC claims. */
  async exchangeCodeForIdentity(
    code: string,
    transaction: NightwatchOAuthTransaction,
  ): Promise<NightwatchIdentity | null> {
    try {
      const discovery = await this.discovery();
      const tokenResponse = await fetch(discovery.token_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grantType: "authorization_code",
          code,
          redirectUri: this.callbackURL,
          clientId: this.clientId,
          codeVerifier: transaction.verifier,
        }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      const envelope = (await tokenResponse.json()) as NightwatchTokenEnvelope;
      const accessToken = envelope.data?.accessToken;
      const idToken = envelope.data?.idToken;
      if (!tokenResponse.ok || !accessToken || !idToken) {
        this.logger.error(`Nightwatch token exchange failed with HTTP ${tokenResponse.status}.`);
        return null;
      }

      if (!this.remoteKeys || this.remoteKeys.jwksUri !== discovery.jwks_uri) {
        this.remoteKeys = { jwksUri: discovery.jwks_uri, keys: createRemoteJWKSet(new URL(discovery.jwks_uri)) };
      }
      const { payload } = await jwtVerify(idToken, this.remoteKeys.keys, {
        issuer: discovery.issuer,
        audience: this.clientId,
        algorithms: ["RS256"],
      });
      if (!payload.sub || payload.nonce !== transaction.nonce) {
        this.logger.error("Nightwatch ID token subject or nonce validation failed.");
        return null;
      }

      const userinfoResponse = await fetch(discovery.userinfo_endpoint, {
        headers: { authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      const userinfo = (await userinfoResponse.json()) as { sub?: string; email?: string; name?: string };
      if (!userinfoResponse.ok || userinfo.sub !== payload.sub) {
        this.logger.error("Nightwatch userinfo validation failed.");
        return null;
      }
      return {
        subject: payload.sub,
        email: typeof userinfo.email === "string" && userinfo.email ? userinfo.email : undefined,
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
    displayName?: string;
    ipAddress: string;
    userAgent: string;
    response: Response;
  }): Promise<LoginResult> {
    const { subject, email, displayName, ipAddress, userAgent, response } = params;
    const linkedIdentity = await this.prisma.accountExternalIdentity.findUnique({
      where: { platform_externalAccountId: { platform: NIGHTWATCH_PLATFORM, externalAccountId: subject } },
      include: { user: true },
    });
    let user = linkedIdentity?.user;

    if (!user && email) {
      const existing = await this.prisma.user.findUnique({ where: { email } });
      if (existing) {
        user = await this.prisma.$transaction(async (transaction) => {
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
      await this.prisma.$transaction(async (transaction) => {
        await transaction.accountExternalIdentity.update({
          where: { platform_externalAccountId: { platform: NIGHTWATCH_PLATFORM, externalAccountId: subject } },
          data: { displayName },
        });
        await transaction.user.update({
          where: { id: user.id },
          data: { name: user.name ?? displayName ?? undefined },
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

  private discovery(): Promise<NightwatchDiscovery> {
    this.discoveryPromise ??= this.fetchDiscovery().catch((error) => {
      this.discoveryPromise = undefined;
      throw error;
    });
    return this.discoveryPromise;
  }

  private async fetchDiscovery(): Promise<NightwatchDiscovery> {
    const response = await fetch(`${this.issuer}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const discovery = (await response.json()) as NightwatchDiscovery;
    if (
      !response.ok ||
      discovery.issuer !== this.issuer ||
      !discovery.authorization_endpoint ||
      !discovery.token_endpoint ||
      !discovery.userinfo_endpoint ||
      !discovery.jwks_uri
    ) {
      throw new Error("Nightwatch OIDC discovery is invalid or does not match the configured issuer.");
    }
    return discovery;
  }
}
