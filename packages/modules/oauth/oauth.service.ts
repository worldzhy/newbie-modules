import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { Request } from "express";
import { OAuthClient, Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { generateHash } from "@devbie/newbie/utilities/common.util";
import { TokenService } from "@modules/security/token/token.service";
import { AuditAction, AuditActorType, AuditEvent, AuditLogService } from "@modules/audit/audit-log.service";
import { SessionService } from "@modules/account/modules/session/session.service";

/**
 * Authorization Code Flow (RFC 6749 §4.1) with PKCE (RFC 7636). Standalone
 * module, so the host can opt in via `newbie modules add oauth`. Business
 * state (clients, codes, consents) lives here; bearer transport stays in
 * security. Access tokens are minted by account's SessionService so an OAuth
 * session is indistinguishable from a web session except for its non-null
 * `oauthClientId` / `oauthScope` columns.
 */

/** Authorization codes are single-use and short-lived. */
const CODE_TTL_MS = 5 * 60 * 1000;
/** PKCE challenge method we accept. S256 is mandatory; plain is refused. */
const PKCE_METHOD_S256 = "S256";

/** Shape returned to the controller when authorize needs a consent page. */
export type AuthorizeChallenge = {
  /** Render the consent page; user approval continues the flow. */
  requireConsent: true;
  client: OAuthClient;
  requestedScope: string;
  // OIDC nonce 需随 consent 页重定向透传给 approveConsent（ADR-039 阶段 2）。
  nonce?: string;
};

/** Shape returned to the controller when authorize can redirect immediately. */
export type AuthorizeRedirect = {
  /** Redirect back to the client with the issued code. */
  requireConsent: false;
  redirectUri: string;
  code: string;
  state: string;
};

@Injectable()
export class OAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenService: TokenService,
    private readonly sessionService: SessionService,
    private readonly auditLogService: AuditLogService,
  ) {}

  // ---------------------------------------------------------------------------
  // Browser session resolution (used by authorize when NoGuard lets the
  // request reach the controller without an upstream guard having populated
  // req.user)
  // ---------------------------------------------------------------------------

  /**
   * Resolve the logged-in user for a browser request. Header takes priority
   * (SPA / API callers), then the `access_token` HttpOnly cookie set at login
   * (top-level browser redirects to `/oauth/authorize`). Returns null when
   * neither source yields a valid access token — the controller then 302s to
   * the login page.
   */
  async resolveUserFromRequest(req: Request): Promise<{ userId: string; sessionId: number } | null> {
    const header = req.headers.authorization;
    const headerToken = header?.startsWith("Bearer ") ? header.slice(7) : null;
    const cookieToken = (req.cookies?.["access_token"] as string | undefined) ?? null;
    const rawToken = headerToken ?? cookieToken;
    if (!rawToken) {
      return null;
    }

    let payload: { userId?: string; sid?: number };
    try {
      payload = this.tokenService.verifyUserAccessToken(rawToken);
    } catch {
      return null;
    }
    if (typeof payload.userId !== "string" || typeof payload.sid !== "number") {
      return null;
    }

    // Access tokens name the live session through `sid` (ADR-051). A session
    // row that no longer exists (revoked) means the token is no longer valid.
    const session = await this.prisma.session.findUnique({
      where: { id: payload.sid },
      select: { id: true, userId: true },
    });
    if (!session) {
      return null;
    }
    return { userId: session.userId, sessionId: session.id };
  }

  // ---------------------------------------------------------------------------
  // Admin client management (IAM; permission gate lives on the controller)
  // ---------------------------------------------------------------------------

  async createClient(params: {
    actorId: string;
    ipAddress?: string;
    userAgent?: string;
    data: Pick<Prisma.OAuthClientCreateInput, "clientId" | "redirectUris" | "scopes" | "description">;
  }): Promise<ExposeClient & { clientSecret?: string }> {
    const existing = await this.prisma.oAuthClient.findUnique({ where: { clientId: params.data.clientId } });
    if (existing) {
      throw new BadRequestException({
        error: "invalid_client",
        error_description: `client_id "${params.data.clientId}" already exists`,
      });
    }

    // A public client (e.g. a desktop app) carries no secret. A confidential
    // client's secret is generated here and returned exactly once; only its
    // hash is stored.
    const clientSecret = await this.tokenService.generateRandomString(48, "url-safe");
    const client = await this.prisma.oAuthClient.create({
      data: {
        ...params.data,
        clientSecretHash: await generateHash(clientSecret),
        createdBy: params.actorId,
      },
    });

    await this.auditLogService.record(AuditEvent.OAUTH_CLIENT_CREATED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.CREATE,
      resourceType: Prisma.ModelName.OAuthClient,
      resourceId: client.clientId,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      detail: { description: client.description, publicClient: false },
    });

    return { ...this.redact(client), clientSecret };
  }

  async listClients(): Promise<ExposeClient[]> {
    const clients = await this.prisma.oAuthClient.findMany({ orderBy: { id: "asc" } });
    return clients.map((client) => this.redact(client));
  }

  async revokeClient(params: { clientId: string; actorId: string; ipAddress?: string; userAgent?: string }) {
    const client = await this.getActiveClient(params.clientId);
    const revoked = await this.prisma.oAuthClient.update({
      where: { clientId: client.clientId },
      data: { revokedAt: new Date() },
    });
    await this.auditLogService.record(AuditEvent.OAUTH_CLIENT_REVOKED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.REVOKE,
      resourceType: Prisma.ModelName.OAuthClient,
      resourceId: client.clientId,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    return this.redact(revoked);
  }

  // ---------------------------------------------------------------------------
  // Authorize -> consent -> code
  // ---------------------------------------------------------------------------

  /**
   * Validate an authorize request and either short-circuit to a redirect (an
   * existing standing consent covers the requested scope) or ask the controller
   * to render the consent page.
   *
   * Hard validation failures throw an OAuth error and never render a consent
   * page, so a probe cannot learn whether a redirect URI or client exists.
   */
  async authorize(params: {
    userId: string;
    clientId: string;
    redirectUri: string;
    scope: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    state: string;
    nonce?: string;
  }): Promise<AuthorizeChallenge | AuthorizeRedirect> {
    const client = await this.getActiveClient(params.clientId);

    const requestedScopeSet = this.validateClientAuthorization(client, params);

    if (params.codeChallengeMethod !== PKCE_METHOD_S256 || !params.codeChallenge) {
      throw new BadRequestException({
        error: "invalid_request",
        error_description: "S256 PKCE code_challenge is required",
      });
    }

    // Standing consent: an existing consent row whose granted scope covers the
    // requested scope skips the page and issues the code immediately.
    const consent = await this.prisma.oAuthConsent.findUnique({
      where: { userId_clientId: { userId: params.userId, clientId: client.clientId } },
    });
    if (consent && !consent.revokedAt && this.scopeCovers(consent.scopeGranted, requestedScopeSet)) {
      const code = await this.issueCode({
        client,
        userId: params.userId,
        scope: params.scope,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        nonce: params.nonce,
      });
      return { requireConsent: false, redirectUri: params.redirectUri, code, state: params.state };
    }

    return { requireConsent: true, client, requestedScope: params.scope, nonce: params.nonce };
  }

  /**
   * User approved the consent page. Persist (or widen) the standing consent
   * row, then issue the authorization code and hand back the redirect target.
   */
  async approveConsent(params: {
    userId: string;
    clientId: string;
    scope: string;
    redirectUri: string;
    codeChallenge: string;
    state: string;
    nonce?: string;
  }): Promise<AuthorizeRedirect> {
    const client = await this.getActiveClient(params.clientId);
    const requestedScopeSet = this.validateClientAuthorization(client, params);
    if (!params.codeChallenge) {
      throw new BadRequestException({
        error: "invalid_request",
        error_description: "S256 PKCE code_challenge is required",
      });
    }

    const grantedScope = requestedScopeSet.join(" ");
    await this.prisma.oAuthConsent.upsert({
      where: { userId_clientId: { userId: params.userId, clientId: client.clientId } },
      create: { userId: params.userId, clientId: client.clientId, scopeGranted: grantedScope },
      update: { scopeGranted: grantedScope, revokedAt: null },
    });

    await this.auditLogService.record(AuditEvent.OAUTH_AUTHORIZE_CONSENT, {
      actorType: AuditActorType.USER,
      actorId: params.userId,
      action: AuditAction.APPROVE,
      resourceType: Prisma.ModelName.OAuthClient,
      resourceId: client.clientId,
      detail: { scope: grantedScope },
    });

    const code = await this.issueCode({
      client,
      userId: params.userId,
      scope: grantedScope,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      nonce: params.nonce,
    });
    return { requireConsent: false, redirectUri: params.redirectUri, code, state: params.state };
  }

  private validateClientAuthorization(
    client: OAuthClient,
    params: { redirectUri: string; scope: string; nonce?: string },
  ): string[] {
    if (!client.redirectUris.includes(params.redirectUri)) {
      throw new BadRequestException({
        error: "invalid_redirect_uri",
        error_description: "redirect_uri is not registered for this client",
      });
    }

    const requestedScopeSet = params.scope.split(/\s+/).filter(Boolean);
    const scopeOutsideWhitelist = requestedScopeSet.filter((scope) => !client.scopes.includes(scope));
    if (scopeOutsideWhitelist.length > 0) {
      throw new BadRequestException({
        error: "invalid_scope",
        error_description: `scope(s) outside client whitelist: ${scopeOutsideWhitelist.join(" ")}`,
      });
    }

    if (requestedScopeSet.includes("openid") && !params.nonce) {
      throw new BadRequestException({
        error: "invalid_request",
        error_description: "nonce is required when requesting the openid scope",
      });
    }

    return requestedScopeSet;
  }

  private async issueCode(params: {
    client: OAuthClient;
    userId: string;
    scope: string;
    redirectUri: string;
    codeChallenge: string;
    nonce?: string;
  }): Promise<string> {
    const code = randomBytes(32).toString("hex");
    await this.prisma.oAuthAuthorizationCode.create({
      data: {
        code,
        clientId: params.client.clientId,
        userId: params.userId,
        codeChallenge: params.codeChallenge,
        codeChallengeMethod: PKCE_METHOD_S256,
        scope: params.scope,
        // OIDC nonce 透传：非 openid 流程写 NULL（ADR-039 阶段 2）。
        nonce: params.nonce ?? null,
        redirectUri: params.redirectUri,
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
      },
    });
    return code;
  }

  // ---------------------------------------------------------------------------
  // code -> token
  // ---------------------------------------------------------------------------

  async exchangeCodeForToken(params: {
    code: string;
    redirectUri: string;
    clientId: string;
    codeVerifier: string;
    ipAddress: string;
    userAgent: string;
  }): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    scope: string;
    // 仅当授予 scope 含 openid 时签发并返回（ADR-039 阶段 2）。
    idToken?: string;
  }> {
    const oauthError = (description: string) =>
      new BadRequestException({ error: "invalid_grant", error_description: description });

    const codeRow = await this.prisma.oAuthAuthorizationCode.findUnique({
      where: { code: params.code },
      include: { client: true },
    });

    // Every failure path collapses to the same generic invalid_grant so an
    // attacker cannot probe which check failed (existence, replay, expiry).
    if (!codeRow || codeRow.usedAt || codeRow.expiresAt < new Date()) {
      throw oauthError("authorization code is invalid, expired, or already used");
    }
    if (codeRow.clientId !== params.clientId) {
      throw oauthError("client_id mismatch");
    }
    if (codeRow.redirectUri !== params.redirectUri) {
      throw oauthError("redirect_uri mismatch");
    }
    if (codeRow.client.revokedAt) {
      throw oauthError("client has been revoked");
    }

    // PKCE: S256(code_verifier) must equal the stored challenge, compared in
    // constant time.
    const expectedChallenge = createHash("sha256").update(params.codeVerifier).digest("base64url");
    if (
      expectedChallenge.length !== codeRow.codeChallenge.length ||
      !timingSafeEqual(Buffer.from(expectedChallenge), Buffer.from(codeRow.codeChallenge))
    ) {
      throw oauthError("PKCE code_verifier mismatch");
    }

    // Mark the code used before minting tokens so a concurrent replay loses
    // the CAS race and sees usedAt set.
    const markUsed = await this.prisma.oAuthAuthorizationCode.updateMany({
      where: { code: codeRow.code, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (markUsed.count !== 1) {
      throw oauthError("authorization code is invalid, expired, or already used");
    }

    // 创建会话时就写入 OAuth 上下文，确保首次签发的 access token 以 client_id
    // 作为 aud；不能先签成 Web token 再补写会话列。
    const session = await this.sessionService.generate({
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      userId: codeRow.userId,
      oauthClientId: codeRow.clientId,
      oauthScope: codeRow.scope,
    });

    await this.auditLogService.record(AuditEvent.OAUTH_TOKEN_ISSUED, {
      actorType: AuditActorType.USER,
      actorId: codeRow.userId,
      action: AuditAction.ISSUE,
      resourceType: Prisma.ModelName.OAuthClient,
      resourceId: codeRow.clientId,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      detail: { scope: codeRow.scope, sessionId: session.id },
    });

    // RFC 6749 §5.1: `expires_in` is the lifetime in seconds. The config stores
    // a human "10m" string, so we convert it.
    const grantedScopes = codeRow.scope.split(/\s+/).filter(Boolean);
    // OIDC（ADR-039 阶段 2）：授予 scope 含 openid 时签发 id_token，claims 中的
    // nonce 取自授权码记录，依赖方回调时比对以防护重放。
    const idToken = grantedScopes.includes("openid")
      ? this.tokenService.signIdToken({
          userId: codeRow.userId,
          clientId: codeRow.clientId,
          nonce: codeRow.nonce,
        })
      : undefined;

    return {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiresIn: 600, // SECURITY_TOKEN_EXPIRES_IN.userAccess ("10m") in seconds
      scope: codeRow.scope,
      ...(idToken ? { idToken } : {}),
    };
  }

  // ---------------------------------------------------------------------------
  // refresh_token grant (RFC 6749 §6)
  // ---------------------------------------------------------------------------

  /**
   * Rotates a refresh token into a new access/refresh pair. 复用
   * SessionService.refresh 的 CAS 旋转 / 幂等重放 / 重用即吊销语义；此处只
   * 叠加 OAuth 维度：该 refresh token 必须属于 `clientId` 的 OAuth 会话
   * （web 会话没有 oauthClientId，一律拒绝）。
   *
   * 返回的 id_token 仅在授予 scope 含 openid 时签发。OIDC Core §12.2：刷新
   * 得到的 id_token 不强制携带 nonce——nonce 存于已消费的授权码上，session
   * 不保留，故此处省略 nonce claim（依赖方刷新时只校验 sub/iss/aud/exp/签名，
   * nonce 仅在首次回调校验）。
   */
  async refreshTokenGrant(params: {
    refreshToken: string;
    clientId: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    scope: string;
    idToken?: string;
  }> {
    if (!params.refreshToken) {
      throw new BadRequestException({
        error: "invalid_request",
        error_description: "refreshToken is required for the refresh_token grant",
      });
    }

    // 与授权码交换一致：所有失败路径折叠为通用 invalid_grant，避免探测。
    let session;
    try {
      session = await this.sessionService.refresh(params.refreshToken);
    } catch {
      throw new BadRequestException({
        error: "invalid_grant",
        error_description: "refresh token is invalid, expired, or revoked",
      });
    }

    // 仅接受签发給该 client 的 OAuth 会话。web 会话（oauthClientId 为空）或
    // 跨 client 的 refresh token 一律拒绝。
    if (!session.oauthClientId || session.oauthClientId !== params.clientId) {
      throw new BadRequestException({
        error: "invalid_grant",
        error_description: "refresh token was not issued to this client",
      });
    }

    const scope = session.oauthScope ?? "";
    const idToken = scope.split(/\s+/).filter(Boolean).includes("openid")
      ? this.tokenService.signIdToken({ userId: session.userId, clientId: session.oauthClientId })
      : undefined;

    await this.auditLogService.record(AuditEvent.OAUTH_TOKEN_ISSUED, {
      actorType: AuditActorType.USER,
      actorId: session.userId,
      action: AuditAction.ISSUE,
      resourceType: Prisma.ModelName.OAuthClient,
      resourceId: session.oauthClientId,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      detail: { scope, sessionId: session.id, grant: "refresh_token" },
    });

    return {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiresIn: 600, // SECURITY_TOKEN_EXPIRES_IN.userAccess ("10m") in seconds
      scope,
      ...(idToken ? { idToken } : {}),
    };
  }

  /**
   * RFC 7009 public-client revoke. Unknown tokens and tokens owned by another
   * client are indistinguishable and never delete a session. The audit actor is
   * resolved from the matched session, not from an additional bearer token.
   */
  async revokeToken(params: { refreshToken: string; clientId: string; ipAddress?: string; userAgent?: string }) {
    const tokenHash = this.tokenService.hashToken(params.refreshToken);
    const session = await this.prisma.session.findFirst({
      where: { OR: [{ refreshTokenHash: tokenHash }, { previousRefreshTokenHash: tokenHash }] },
      select: { id: true, userId: true, oauthClientId: true, refreshTokenHash: true },
    });
    if (!session || session.oauthClientId !== params.clientId) return;

    await this.sessionService.revokeSession(session.id);
    const matched = session.refreshTokenHash === tokenHash ? "current" : "previous";
    await this.auditLogService.record(AuditEvent.SESSION_REVOKED, {
      actorType: AuditActorType.USER,
      actorId: session.userId,
      action: AuditAction.REVOKE,
      resourceType: Prisma.ModelName.Session,
      resourceId: String(session.id),
      detail: { reason: "oauth_revoke", matched },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    await this.auditLogService.record(AuditEvent.OAUTH_TOKEN_REVOKED, {
      actorType: AuditActorType.USER,
      actorId: session.userId,
      action: AuditAction.REVOKE,
      resourceType: Prisma.ModelName.Session,
      resourceId: String(session.id),
      detail: { matched, clientId: params.clientId },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private async getActiveClient(clientId: string): Promise<OAuthClient> {
    const client = await this.prisma.oAuthClient.findUnique({ where: { clientId } });
    if (!client || client.revokedAt) {
      throw new NotFoundException({
        error: "invalid_client",
        error_description: "unknown or revoked client",
      });
    }
    return client;
  }

  /** A consent scope (space-separated) covers the requested scope set. */
  private scopeCovers(grantedScope: string, requested: string[]): boolean {
    const granted = new Set(grantedScope.split(/\s+/).filter(Boolean));
    return requested.every((s) => granted.has(s));
  }

  /** Never leak the secret hash back to callers. */
  private redact(client: OAuthClient): ExposeClient {
    const { clientSecretHash, ...rest } = client;
    void clientSecretHash;
    return rest;
  }
}

type ExposeClient = Omit<OAuthClient, "clientSecretHash">;
