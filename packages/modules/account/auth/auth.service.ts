import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma, User, UserStatus } from "@generated/prisma/client";
import { Response } from "express";
import {
  EMAIL_USER_CONFLICT,
  INVALID_EMAIL,
  UNVERIFIED_EMAIL,
  UNVERIFIED_LOCATION,
  USER_NOT_FOUND,
} from "@devbie/newbie/exceptions/errors.constants";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { SignUpDto } from "@modules/account/auth/auth.dto";
import { Expose, expose } from "@modules/account/helpers/expose";
import { verifyEmail } from "@modules/account/helpers/validator";
import { GeolocationService } from "@modules/audit/helpers/geolocation.service";
import { ApprovedSubnetService } from "@modules/account/modules/approved-subnet/approved-subnet.service";
import { TwoFactorService } from "@modules/account/modules/two-factor/two-factor.service";
import { IssuedLoginSession, LoginResult } from "@modules/account/account.interface";
import { AuditAction, AuditEvent, AuditLogService } from "@modules/audit/audit-log.service";
import { recordLoginFailure } from "./login-audit";
import { inactiveAccountError } from "./inactive-account";
import { SessionService } from "@modules/account/modules/session/session.service";
import { CookieService } from "@modules/security/cookie/cookie.service";
import { TokenService } from "@modules/security/token/token.service";
import { TokenSubject } from "@modules/security/token/token.constants";
import { LimitLoginByUserService } from "@modules/security/rate-limiter/rate-limiter.service";
import { AwsSesService } from "@modules/aws-ses/aws-ses.service";
import { buildUiAvatarsUrl } from "@modules/account/helpers/ui-avatar";
import anonymize from "ip-anonymize";

/**
 * Rejection for a self-service account that exists but has not been approved by
 * an administrator yet. Subclasses ForbiddenException because it is an account
 * state failure (ADR-001), and carries a message actionable for the user.
 */
export class PendingApprovalException extends ForbiddenException {
  constructor() {
    super("Your account is pending administrator approval.");
  }
}

@Injectable()
export class AuthService {
  private appFrontendUrl: string;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly sessionService: SessionService,
    private readonly tokenService: TokenService,
    private readonly cookieService: CookieService,
    private readonly approvedSubnetService: ApprovedSubnetService,
    private readonly auditLogService: AuditLogService,
    private readonly geolocationService: GeolocationService,
    private readonly ses: AwsSesService,
    private readonly limitLoginByUserService: LimitLoginByUserService,
    private readonly twoFactorService: TwoFactorService,
  ) {
    this.appFrontendUrl = this.config.getOrThrow("framework.app.frontendUrl");
  }

  async login(params: {
    ipAddress: string;
    userAgent: string;
    userId: string;
    response: Response;
    /**
     * True only for the TOTP challenge completion (/auth/login-by-totp), where
     * the second factor has just been verified and the gate must not loop.
     */
    mfaVerified?: boolean;
  }): Promise<LoginResult> {
    // [step 0] Load the user once and check email verification plus login location.
    await this.checkLoginEligibility({
      userId: params.userId,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    const issued = await this.issueLoginSession(params);
    if ("mfaChallenge" in issued) return issued.mfaChallenge;
    return { token: issued.token, tokenExpiresInSeconds: issued.tokenExpiresInSeconds };
  }

  /**
   * Shared session-issuance exit for every login channel. Channels that resolve
   * identity out-of-band (Lark OAuth, WeChat mini-program) bypass
   * checkLoginEligibility by design but must still issue sessions through here,
   * so the account-level TOTP gate, lastLoginAt update, per-user rate-limit
   * reset, refresh-token transport, LOGIN audit and token-expiry computation
   * stay uniform across channels (ADR-006/ADR-007).
   *
   * When `response` is provided the refresh token is set as an httpOnly cookie;
   * cookie-less clients (the WeChat mini-program) read it from the returned
   * credentials instead.
   */
  async issueLoginSession(params: {
    ipAddress: string;
    userAgent: string;
    userId: string;
    response?: Response;
    mfaVerified?: boolean;
  }): Promise<IssuedLoginSession> {
    // [step 0] Account-state gate. Self-service channels (password sign-up and
    // first Google/Lark/WeChat login) provision accounts as PENDING_APPROVAL,
    // and no session may exist before an administrator accepts them. This sits
    // at the shared exit so the rule holds for every channel instead of only
    // the ones that remember to pre-check; INACTIVE is re-checked here for the
    // channels (WeChat) that do not pre-check it.
    const account = await this.prisma.user.findUnique({
      where: { id: params.userId },
      select: { status: true },
    });
    if (!account) {
      await recordLoginFailure(this.auditLogService, {
        actorId: params.userId,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
        detail: { reason: "user_not_found" },
      });
      throw new NotFoundException(USER_NOT_FOUND);
    }
    if (account.status === UserStatus.PENDING_APPROVAL) {
      await recordLoginFailure(this.auditLogService, {
        actorId: params.userId,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
        detail: { reason: "pending_approval" },
      });
      throw new PendingApprovalException();
    }
    if (account.status === UserStatus.INACTIVE) {
      await recordLoginFailure(this.auditLogService, {
        actorId: params.userId,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
        detail: { reason: "account_disabled" },
      });
      throw inactiveAccountError();
    }

    // [step 1] Account-level TOTP gate. Sitting in the single issuance exit, it
    // protects every login channel; the client completes the challenge through
    // /auth/login-by-totp before any session exists.
    const mfaChallenge = await this.twoFactorService.evaluateLoginMfaGate(params.userId, params.mfaVerified);
    if (mfaChallenge) return { mfaChallenge };

    // [step 2] Update last login time and generate a new session atomically.
    // Existing sessions are intentionally left intact: the platform supports
    // concurrent sessions across multiple devices.
    const session = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: params.userId },
        data: { lastLoginAt: new Date() },
      });

      return await this.sessionService.generateWithTransaction(tx, {
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
        userId: params.userId,
      });
    });

    // [step 3] Reset the per-user login rate limit so earlier failed attempts
    // do not lock out a user who finally authenticated successfully.
    await this.limitLoginByUserService.delete(params.userId);

    // [step 4] Set the refresh token cookie for browser clients, plus a
    // short-lived access-token cookie. The latter lets a top-level browser
    // redirect (e.g. to `/oauth/authorize` for third-party desktop clients
    // such as ledger) authenticate without JS reading the body token and
    // attaching an Authorization header. The body still returns both tokens
    // unchanged for SPA / API consumers.
    if (params.response) {
      this.cookieService.set(params.response, this.cookieService.generateForRefreshToken(session.refreshToken));
      this.cookieService.set(params.response, this.cookieService.generateForAccessToken(session.accessToken));
    }

    // [step 5] Record the login.
    await this.auditLogService.record(AuditEvent.LOGIN, {
      actorId: params.userId,
      action: AuditAction.LOGIN,
      // A successful login acts on the session it just minted.
      resourceType: Prisma.ModelName.Session,
      resourceId: String(session.id),
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    // [step 6] Return the minted credentials; callers decide what to expose.
    const accessTokenInfo = this.tokenService.verifyUserAccessToken(session.accessToken);
    return {
      token: session.accessToken,
      refreshToken: session.refreshToken,
      tokenExpiresInSeconds: accessTokenInfo.exp - accessTokenInfo.iat,
    };
  }

  async signup(params: { ipAddress: string; userData: SignUpDto }): Promise<Expose<User>> {
    // Normalize the email up front: the conflict check below must compare
    // against the lower-cased form the Prisma extension stores, otherwise a
    // case-variant duplicate slips past count() and fails as a raw unique
    // constraint error instead of a clean 409.
    const { email: rawEmail, ...data } = params.userData;
    const email = rawEmail.trim().toLowerCase();

    // audit: not required — signup input validation rejects the request
    // before any account identity is resolved; this is not a login attempt.
    if (!verifyEmail(email)) {
      throw new BadRequestException(INVALID_EMAIL);
    }

    if ((await this.prisma.user.count({ where: { email } })) > 0) {
      throw new ConflictException(EMAIL_USER_CONFLICT);
    }

    // Generate profile picture.
    const uiAvatarsUrl = buildUiAvatarsUrl({
      name: data.name,
      firstName: data.firstName,
      lastName: data.lastName,
      fallback: email.split("@")[0],
    });

    // Create user. Default role assignment is a host concern (see ADR-040).
    // Self-service sign-up never grants access on its own: the account starts
    // PENDING_APPROVAL and an administrator accepts or rejects it in the IAM
    // console. No session is issued by this endpoint either way.
    const user = await this.prisma.user.create({
      data: {
        ...data,
        email,
        status: UserStatus.PENDING_APPROVAL,
        emails: { create: { email } },
        uiAvatarsUrl,
      },
      include: { emails: { select: { id: true } } },
    });

    // Auto-approve the email only in explicit non-production environments; an
    // unset or unexpected ENVIRONMENT must fail closed and send the email.
    // ENVIRONMENT is deployment-level and owned by the framework (declared in
    // the framework env block), so it is not an account-scoped config key.
    const environment = this.config.get<string>("ENVIRONMENT");
    if (environment === "development" || environment === "test") {
      const emailId = user.emails[0]?.id;
      if (emailId)
        await this.prisma.email.update({
          where: { id: emailId },
          data: { isVerified: true },
        });
    } else {
      await this.ses.sendEmailWithTemplate({
        toAddress: `"${user.name}" <${email}>`,
        template: {
          "auth/verify-email": {
            userName: user.name || "Dear",
            link: `${this.config.get<string>(
              "framework.app.frontendUrl",
            )}/auth/link/verify-email?token=${this.tokenService.sign({
              payload: { id: user.emails[0].id },
              options: {
                subject: TokenSubject.APPROVE_EMAIL_TOKEN,
                expiresIn: "7d",
              },
            })}`,
            linkValidDays: 7,
          },
        },
      });
    }

    await this.approvedSubnetService.approveNewSubnet(user.id, params.ipAddress);
    await this.auditLogService.record(AuditEvent.SIGNUP, {
      actorId: user.id,
      action: AuditAction.CREATE,
      resourceType: Prisma.ModelName.User,
      resourceId: user.id,
      ipAddress: params.ipAddress,
    });
    return expose(user);
  }

  async refreshAccessToken(params: { refreshToken: string; response: Response }) {
    // [step 1]  Refresh
    const session = await this.sessionService.refresh(params.refreshToken);

    // [step 2] Set refresh token in cookie.
    this.cookieService.set(params.response, this.cookieService.generateForRefreshToken(session.refreshToken));

    // [step 2b] Keep the short-lived access_token cookie fresh across refreshes.
    // It is set once at login and never rotated by the SPA's header-based
    // refreshes, so without this it expires after one access-token lifetime and
    // a later top-level browser navigation to /oauth/authorize carries no
    // identity (ADR-084). SameSite=Lax so it rides the top-level redirect.
    this.cookieService.set(params.response, this.cookieService.generateForAccessToken(session.accessToken));

    // [step 3] Return access token.
    const accessTokenInfo = this.tokenService.verifyUserAccessToken(session.accessToken);
    return {
      token: session.accessToken,
      tokenExpiresInSeconds: accessTokenInfo.exp - accessTokenInfo.iat,
    };
  }

  /**
   * Single-query login gate: email verification and (when enabled) location
   * approval are both evaluated from one user load. A correct credential that
   * still fails this gate is a failed login and is audited like one.
   */
  private async checkLoginEligibility(params: { userId: string; ipAddress: string; userAgent: string }): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: params.userId },
      select: { email: true, name: true, emails: true, checkLocationOnLogin: true },
    });
    if (!user) {
      await recordLoginFailure(this.auditLogService, {
        actorId: params.userId,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
        detail: { reason: "user_not_found" },
      });
      throw new NotFoundException(USER_NOT_FOUND);
    }

    if (!user.emails.find((i) => i.email === user.email)?.isVerified) {
      await recordLoginFailure(this.auditLogService, {
        actorId: params.userId,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
        detail: { reason: "email_unverified" },
      });
      throw new UnauthorizedException(UNVERIFIED_EMAIL);
    }

    if (!user.checkLocationOnLogin) return;

    const isApproved = await this.approvedSubnetService.isSubnetApproved(params.userId, params.ipAddress);
    if (!isApproved) {
      const location = await this.geolocationService.getLocation(params.ipAddress);
      const locationName =
        [location?.city?.names?.en, (location?.subdivisions ?? [])[0]?.names?.en, location?.country?.names?.en]
          .filter((i) => i)
          .join(", ") || "Unknown location";
      if (user.email) {
        this.ses.sendEmailWithTemplate({
          toAddress: user.email,
          template: {
            "auth/verify-subnet": {
              userName: user.name ?? "friend",
              locationName,
              link: `${this.appFrontendUrl}/auth/link/approve-subnet?token=${this.tokenService.sign({
                // Bind the token to the subnet that was just denied. Without
                // this, a token lifted from the email could be replayed from
                // any network and would approve the attacker's subnet instead.
                payload: { userId: params.userId, subnet: anonymize(params.ipAddress) },
                options: {
                  subject: TokenSubject.APPROVE_SUBNET_TOKEN,
                  expiresIn: "30m",
                },
              })}`,
              linkValidMinutes: 30,
            },
          },
        });
      }

      await recordLoginFailure(this.auditLogService, {
        actorId: params.userId,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
        detail: { reason: "location_unapproved" },
      });
      throw new UnauthorizedException(UNVERIFIED_LOCATION);
    }
  }

  /**
   * Complete a Google OAuth login after Passport has verified the Google
   * profile. A first-time Google account is provisioned as a platform user;
   * an existing user goes through the same login flow as every other method.
   */
  async loginByGoogle(params: {
    email: string;
    displayName: string;
    ipAddress: string;
    userAgent: string;
    response: Response;
  }): Promise<LoginResult> {
    const email = params.email.toLowerCase();
    let user = await this.prisma.user.findUnique({ where: { email } });

    if (!user) {
      // Google has already verified ownership of the email, so the Email
      // record is created pre-verified and no verification email is sent.
      const uiAvatarsUrl = buildUiAvatarsUrl({
        name: params.displayName || undefined,
        fallback: email.split("@")[0],
      });
      user = await this.prisma.user.create({
        data: {
          email,
          name: params.displayName || null,
          uiAvatarsUrl,
          // A first-time Google identity is self-provisioned and must wait for
          // administrator approval, like every other self-service channel.
          status: UserStatus.PENDING_APPROVAL,
          emails: { create: { email, isVerified: true } },
        },
      });
      // Approving the current subnet lets the location check inside login()
      // pass, mirroring the password signup path.
      await this.approvedSubnetService.approveNewSubnet(user.id, params.ipAddress);
    } else {
      if (user.status === UserStatus.INACTIVE) {
        // Google proved control of the email, so this is a login rejection of
        // a known identity rather than an upstream handshake failure.
        await recordLoginFailure(this.auditLogService, {
          actorId: user.id,
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
          detail: { reason: "account_disabled", provider: "google" },
        });
        throw inactiveAccountError();
      }
      // Sync the verification state: Google proved control of the email.
      await this.prisma.email.updateMany({
        where: { email, isVerified: false },
        data: { isVerified: true },
      });
    }

    return await this.login({
      userId: user.id,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      response: params.response,
    });
  }

  /* End */
}
