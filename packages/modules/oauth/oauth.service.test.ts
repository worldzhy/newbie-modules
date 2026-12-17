import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { OAuthService } from "./oauth.service";

/**
 * Behavior tests for OAuthService (RFC 6749 §4.1 + RFC 7636 PKCE). Prisma,
 * TokenService, SessionService and AuditLogService are replaced by hand-rolled
 * fakes so the tests exercise the authorize validation, consent
 * short-circuit, code minting, PKCE verification, replay rejection and scope
 * whitelist intersection without a database.
 */

const S256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

function buildServices(opts: { scopes?: string[] } = {}) {
  const scopes = opts.scopes ?? ["identity"];
  const client = {
    clientId: "client-app",
    clientSecretHash: null,
    redirectUris: ["client-app://oauth/callback"],
    scopes,
    description: "Client desktop app",
    revokedAt: null,
    createdBy: "admin-1",
  };

  const codes: Record<string, any> = {};
  const consents: Record<string, any> = {};
  const sessions: any[] = [
    {
      id: 42,
      userId: "user-1",
      oauthClientId: "client-app",
      refreshTokenHash: "hash:refresh",
      previousRefreshTokenHash: "hash:previous",
    },
  ];
  const revokedIds: number[] = [];
  const auditRecords: any[] = [];

  const prisma: any = {
    session: {
      findFirst: async ({ where }: any) => {
        const hashes = where.OR.flatMap((condition: any) => Object.values(condition));
        return (
          sessions.find(
            (session) => hashes.includes(session.refreshTokenHash) || hashes.includes(session.previousRefreshTokenHash),
          ) ?? null
        );
      },
    },
    oAuthClient: {
      findUnique: async ({ where }: any) => (where.clientId === client.clientId ? { ...client } : null),
      create: async ({ data }: any) => ({ id: 1, ...data }),
      update: async ({ where, data }: any) => {
        if (where.clientId === client.clientId) Object.assign(client, data);
        return { ...client };
      },
    },
    oAuthAuthorizationCode: {
      findUnique: async ({ where, include }: any) => {
        const row = codes[where.code];
        if (!row) return null;
        return include?.client ? { ...row, client: { ...client } } : { ...row };
      },
      create: async ({ data }: any) => {
        // Mirror Prisma: nullable columns default to null, not undefined, so the
        // updateMany CAS filter `usedAt: null` matches a freshly-issued code.
        codes[data.code] = { ...data, usedAt: null };
        return { ...data };
      },
      updateMany: async ({ where, data }: any) => {
        const row = codes[where.code];
        if (row && row.usedAt === null) {
          Object.assign(row, data);
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    oAuthConsent: {
      findUnique: async ({ where }: any) =>
        consents[`${where.userId_clientId.userId}:${where.userId_clientId.clientId}`] ?? null,
      upsert: async ({ where, create, update }: any) => {
        const key = `${where.userId_clientId.userId}:${where.userId_clientId.clientId}`;
        consents[key] = { ...(consents[key] ?? {}), ...create, ...update };
        return consents[key];
      },
    },
  };

  const generateCalls: any[] = [];
  const sessionService: any = {
    generate: async (params: any) => {
      generateCalls.push(params);
      return { id: 42, userId: "user-1", accessToken: "access", refreshToken: "refresh" };
    },
    revokeByRefreshToken: async () => "current",
    revokeSession: async (sessionId: number) => {
      revokedIds.push(sessionId);
      const index = sessions.findIndex((session) => session.id === sessionId);
      if (index >= 0) sessions.splice(index, 1);
    },
    // 默认拒绝：refresh grant 的用例按需覆盖为返回具体 session。
    refresh: async () => {
      throw new Error("refresh not configured for this test");
    },
  };

  // 捕获 signIdToken 调用，便于断言 id_token 的签发参数（ADR-039 阶段 2）。
  const idTokenCalls: Array<{ userId: string; clientId: string; nonce?: string | null }> = [];
  const tokenService: any = {
    generateRandomString: async () => "hashed-secret",
    hashToken: (token: string) => `hash:${token}`,
    signIdToken: (p: { userId: string; clientId: string; nonce?: string | null }) => {
      idTokenCalls.push(p);
      return `id-token:${p.userId}${p.nonce ? `:${p.nonce}` : ""}`;
    },
  };
  const auditLogService: any = {
    record: async (event: string, params: any) => {
      auditRecords.push({ event, params });
    },
  };

  const service = new OAuthService(prisma, tokenService, sessionService, auditLogService);
  return {
    service,
    client,
    codes,
    consents,
    idTokenCalls,
    sessionService,
    generateCalls,
    sessions,
    revokedIds,
    auditRecords,
  };
}

test("authorize rejects a redirect_uri outside the client whitelist", async () => {
  const { service } = buildServices();
  await assert.rejects(
    () =>
      service.authorize({
        userId: "user-1",
        clientId: "client-app",
        redirectUri: "https://evil.example/callback",
        scope: "identity",
        codeChallenge: S256("verifier"),
        codeChallengeMethod: "S256",
        state: "s",
      }),
    (err: any) => err.getResponse?.().error === "invalid_redirect_uri",
  );
});

test("authorize rejects a scope outside the client whitelist", async () => {
  const { service } = buildServices();
  await assert.rejects(
    () =>
      service.authorize({
        userId: "user-1",
        clientId: "client-app",
        redirectUri: "client-app://oauth/callback",
        scope: "identity admin",
        codeChallenge: S256("verifier"),
        codeChallengeMethod: "S256",
        state: "s",
      }),
    (err: any) => err.getResponse?.().error === "invalid_scope",
  );
});

test("approveConsent rejects a scope outside the client whitelist without writing state", async () => {
  const { service, consents, codes, auditRecords } = buildServices();
  await assert.rejects(
    () =>
      service.approveConsent({
        userId: "user-1",
        clientId: "client-app",
        redirectUri: "client-app://oauth/callback",
        scope: "identity admin",
        codeChallenge: S256("verifier"),
        state: "s",
      }),
    (err: any) => err.getResponse?.().error === "invalid_scope",
  );
  assert.deepEqual(consents, {});
  assert.deepEqual(codes, {});
  assert.deepEqual(auditRecords, []);
});

test("approveConsent requires a nonce for the openid scope", async () => {
  const { service, consents, codes } = buildServices({ scopes: ["openid"] });
  await assert.rejects(
    () =>
      service.approveConsent({
        userId: "user-1",
        clientId: "client-app",
        redirectUri: "client-app://oauth/callback",
        scope: "openid",
        codeChallenge: S256("verifier"),
        state: "s",
      }),
    (err: any) =>
      err.getResponse?.().error === "invalid_request" &&
      err.getResponse?.().error_description === "nonce is required when requesting the openid scope",
  );
  assert.deepEqual(consents, {});
  assert.deepEqual(codes, {});
});

test("approveConsent requires a PKCE challenge", async () => {
  const { service, consents, codes } = buildServices();
  await assert.rejects(
    () =>
      service.approveConsent({
        userId: "user-1",
        clientId: "client-app",
        redirectUri: "client-app://oauth/callback",
        scope: "identity",
        codeChallenge: "",
        state: "s",
      }),
    (err: any) => err.getResponse?.().error === "invalid_request",
  );
  assert.deepEqual(consents, {});
  assert.deepEqual(codes, {});
});

test("authorize requires an S256 PKCE challenge", async () => {
  const { service } = buildServices();
  await assert.rejects(
    () =>
      service.authorize({
        userId: "user-1",
        clientId: "client-app",
        redirectUri: "client-app://oauth/callback",
        scope: "identity",
        codeChallenge: "",
        codeChallengeMethod: "plain",
        state: "s",
      }),
    (err: any) => err.getResponse?.().error === "invalid_request",
  );
});

test("authorize with no standing consent returns a consent challenge", async () => {
  const { service } = buildServices();
  const result = await service.authorize({
    userId: "user-1",
    clientId: "client-app",
    redirectUri: "client-app://oauth/callback",
    scope: "identity",
    codeChallenge: S256("verifier"),
    codeChallengeMethod: "S256",
    state: "s",
  });
  assert.equal(result.requireConsent, true);
});

test("approveConsent persists the standing consent and issues a redirect code", async () => {
  const { service, consents, codes } = buildServices();
  const result = await service.approveConsent({
    userId: "user-1",
    clientId: "client-app",
    scope: "identity",
    redirectUri: "client-app://oauth/callback",
    codeChallenge: S256("verifier"),
    state: "xyz",
  });
  assert.equal(result.requireConsent, false);
  assert.ok(result.code);
  assert.equal(result.state, "xyz");
  assert.equal(consents["user-1:client-app"].scopeGranted, "identity");
  assert.ok(codes[result.code]);
});

test("authorize with a standing covering consent skips the page and redirects", async () => {
  const { service, consents } = buildServices();
  consents["user-1:client-app"] = {
    userId: "user-1",
    clientId: "client-app",
    scopeGranted: "identity",
    revokedAt: null,
  };
  const result = await service.authorize({
    userId: "user-1",
    clientId: "client-app",
    redirectUri: "client-app://oauth/callback",
    scope: "identity",
    codeChallenge: S256("verifier"),
    codeChallengeMethod: "S256",
    state: "s",
  });
  assert.equal(result.requireConsent, false);
  assert.ok(result.code);
});

test("exchangeCodeForToken mints tokens for a valid code and correct PKCE verifier", async () => {
  const { service, codes, generateCalls } = buildServices();
  const issued = await service.approveConsent({
    userId: "user-1",
    clientId: "client-app",
    scope: "identity",
    redirectUri: "client-app://oauth/callback",
    codeChallenge: S256("verifier"),
    state: "s",
  });
  const token = await service.exchangeCodeForToken({
    code: issued.code,
    redirectUri: "client-app://oauth/callback",
    clientId: "client-app",
    codeVerifier: "verifier",
    ipAddress: "127.0.0.1",
    userAgent: "test",
  });
  assert.equal(token.accessToken, "access");
  assert.equal(token.refreshToken, "refresh");
  assert.equal(token.scope, "identity");
  // 非 openid scope 不签发 id_token。
  assert.equal(token.idToken, undefined);
  assert.equal(codes[issued.code].usedAt !== null, true, "code is marked single-use");
  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0].oauthClientId, "client-app");
  assert.equal(generateCalls[0].oauthScope, "identity");
});

test("exchangeCodeForToken rejects a wrong PKCE verifier", async () => {
  const { service } = buildServices();
  const issued = await service.approveConsent({
    userId: "user-1",
    clientId: "client-app",
    scope: "identity",
    redirectUri: "client-app://oauth/callback",
    codeChallenge: S256("verifier"),
    state: "s",
  });
  await assert.rejects(
    () =>
      service.exchangeCodeForToken({
        code: issued.code,
        redirectUri: "client-app://oauth/callback",
        clientId: "client-app",
        codeVerifier: "wrong-verifier",
        ipAddress: "127.0.0.1",
        userAgent: "test",
      }),
    (err: any) => err.getResponse?.().error === "invalid_grant",
  );
});

test("exchangeCodeForToken rejects a replayed (already used) code", async () => {
  const { service } = buildServices();
  const issued = await service.approveConsent({
    userId: "user-1",
    clientId: "client-app",
    scope: "identity",
    redirectUri: "client-app://oauth/callback",
    codeChallenge: S256("verifier"),
    state: "s",
  });
  await service.exchangeCodeForToken({
    code: issued.code,
    redirectUri: "client-app://oauth/callback",
    clientId: "client-app",
    codeVerifier: "verifier",
    ipAddress: "127.0.0.1",
    userAgent: "test",
  });
  // Second exchange of the same code must fail.
  await assert.rejects(
    () =>
      service.exchangeCodeForToken({
        code: issued.code,
        redirectUri: "client-app://oauth/callback",
        clientId: "client-app",
        codeVerifier: "verifier",
        ipAddress: "127.0.0.1",
        userAgent: "test",
      }),
    (err: any) => err.getResponse?.().error === "invalid_grant",
  );
});

test("exchangeCodeForToken rejects a redirect_uri mismatch", async () => {
  const { service } = buildServices();
  const issued = await service.approveConsent({
    userId: "user-1",
    clientId: "client-app",
    scope: "identity",
    redirectUri: "client-app://oauth/callback",
    codeChallenge: S256("verifier"),
    state: "s",
  });
  await assert.rejects(
    () =>
      service.exchangeCodeForToken({
        code: issued.code,
        redirectUri: "client-app://other-callback",
        clientId: "client-app",
        codeVerifier: "verifier",
        ipAddress: "127.0.0.1",
        userAgent: "test",
      }),
    (err: any) => err.getResponse?.().error === "invalid_grant",
  );
});

test("createClient rejects a duplicate clientId", async () => {
  const { service } = buildServices();
  await assert.rejects(
    () =>
      service.createClient({
        actorId: "admin-1",
        data: { clientId: "client-app", redirectUris: ["client-app://oauth/callback"], scopes: ["identity"] },
      }),
    (err: any) => err.getResponse?.().error === "invalid_client",
  );
});

// ---------------------------------------------------------------------------
// OIDC 阶段 2：openid scope + nonce + id_token（ADR-039）
// ---------------------------------------------------------------------------

test("authorize requires a nonce when the openid scope is requested", async () => {
  const { service } = buildServices({ scopes: ["openid", "account.read"] });
  await assert.rejects(
    () =>
      service.authorize({
        userId: "user-1",
        clientId: "client-app",
        redirectUri: "client-app://oauth/callback",
        scope: "openid account.read",
        codeChallenge: S256("verifier"),
        codeChallengeMethod: "S256",
        state: "s",
        // 故意不传 nonce
      }),
    (err: any) => err.getResponse?.().error === "invalid_request",
  );
});

test("authorize with a standing consent persists the nonce on the issued code", async () => {
  const { service, codes, consents } = buildServices({ scopes: ["openid", "account.read"] });
  consents["user-1:client-app"] = {
    userId: "user-1",
    clientId: "client-app",
    scopeGranted: "openid account.read",
    revokedAt: null,
  };
  const result = await service.authorize({
    userId: "user-1",
    clientId: "client-app",
    redirectUri: "client-app://oauth/callback",
    scope: "openid account.read",
    codeChallenge: S256("verifier"),
    codeChallengeMethod: "S256",
    state: "s",
    nonce: "nonce-abc",
  });
  assert.equal(result.requireConsent, false);
  assert.equal(codes[result.code].nonce, "nonce-abc");
});

test("approveConsent persists the nonce on the issued code", async () => {
  const { service, codes } = buildServices({ scopes: ["openid", "account.read"] });
  const result = await service.approveConsent({
    userId: "user-1",
    clientId: "client-app",
    scope: "openid account.read",
    redirectUri: "client-app://oauth/callback",
    codeChallenge: S256("verifier"),
    state: "s",
    nonce: "nonce-xyz",
  });
  assert.equal(codes[result.code].nonce, "nonce-xyz");
});

test("exchangeCodeForToken returns an id_token when the granted scope includes openid", async () => {
  const { service, idTokenCalls } = buildServices({ scopes: ["openid", "account.read"] });
  const issued = await service.approveConsent({
    userId: "user-1",
    clientId: "client-app",
    scope: "openid account.read",
    redirectUri: "client-app://oauth/callback",
    codeChallenge: S256("verifier"),
    state: "s",
    nonce: "nonce-123",
  });
  const token = await service.exchangeCodeForToken({
    code: issued.code,
    redirectUri: "client-app://oauth/callback",
    clientId: "client-app",
    codeVerifier: "verifier",
    ipAddress: "127.0.0.1",
    userAgent: "test",
  });
  assert.equal(typeof token.idToken, "string");
  assert.equal(idTokenCalls.length, 1);
  assert.deepEqual(idTokenCalls[0], {
    userId: "user-1",
    clientId: "client-app",
    nonce: "nonce-123",
  });
});

// ---------------------------------------------------------------------------
// refresh_token grant（RFC 6749 §6，ADR-039 阶段 3 回补）
// ---------------------------------------------------------------------------

// refreshTokenGrant 用到的 session 形状：Session 行 + 新签发的凭据。
const refreshedSession = (over: Record<string, any> = {}) => ({
  id: 42,
  userId: "user-1",
  oauthClientId: "client-app",
  oauthScope: "openid account.read",
  accessToken: "new-access",
  refreshToken: "new-refresh",
  ...over,
});

test("refreshTokenGrant returns a fresh id_token for an openid session", async () => {
  const { service, sessionService, idTokenCalls } = buildServices();
  sessionService.refresh = async () => refreshedSession();
  const token = await service.refreshTokenGrant({ refreshToken: "valid-refresh", clientId: "client-app" });
  assert.equal(token.accessToken, "new-access");
  assert.equal(token.refreshToken, "new-refresh");
  assert.equal(token.scope, "openid account.read");
  assert.equal(typeof token.idToken, "string");
  // 刷新的 id_token 不带 nonce：session 不保留原始 nonce，仅校验 sub/aud。
  assert.deepEqual(idTokenCalls[0], { userId: "user-1", clientId: "client-app" });
});

test("refreshTokenGrant omits the id_token when the session scope lacks openid", async () => {
  const { service, sessionService } = buildServices();
  sessionService.refresh = async () => refreshedSession({ oauthScope: "account.read" });
  const token = await service.refreshTokenGrant({ refreshToken: "r", clientId: "client-app" });
  assert.equal(token.idToken, undefined);
});

test("refreshTokenGrant rejects a refresh token issued to another client", async () => {
  const { service, sessionService } = buildServices();
  sessionService.refresh = async () => refreshedSession({ oauthClientId: "other-client" });
  await assert.rejects(
    () => service.refreshTokenGrant({ refreshToken: "r", clientId: "client-app" }),
    (err: any) => err.getResponse?.().error === "invalid_grant",
  );
});

test("refreshTokenGrant rejects a web session (no oauthClientId)", async () => {
  const { service, sessionService } = buildServices();
  sessionService.refresh = async () => refreshedSession({ oauthClientId: null });
  await assert.rejects(
    () => service.refreshTokenGrant({ refreshToken: "r", clientId: "client-app" }),
    (err: any) => err.getResponse?.().error === "invalid_grant",
  );
});

test("refreshTokenGrant collapses a rejected rotation to invalid_grant", async () => {
  const { service, sessionService } = buildServices();
  sessionService.refresh = async () => {
    throw new Error("refresh token reuse detected");
  };
  await assert.rejects(
    () => service.refreshTokenGrant({ refreshToken: "stolen", clientId: "client-app" }),
    (err: any) => err.getResponse?.().error === "invalid_grant",
  );
});

test("refreshTokenGrant requires a refresh token", async () => {
  const { service } = buildServices();
  await assert.rejects(
    () => service.refreshTokenGrant({ refreshToken: "", clientId: "client-app" }),
    (err: any) => err.getResponse?.().error === "invalid_request",
  );
});

test("revokeToken revokes an owned current or previous refresh token and audits its session actor", async () => {
  const { service, sessions, revokedIds, auditRecords } = buildServices();

  await service.revokeToken({ refreshToken: "previous", clientId: "client-app" });

  assert.deepEqual(revokedIds, [42]);
  assert.equal(sessions.length, 0);
  assert.equal(auditRecords.length, 2);
  assert.equal(auditRecords[0].params.actorId, "user-1");
  assert.equal(auditRecords[0].params.detail.matched, "previous");
  assert.equal(auditRecords[1].params.actorId, "user-1");
});

test("revokeToken treats an unknown token as success without touching sessions", async () => {
  const { service, sessions, revokedIds, auditRecords } = buildServices();

  await service.revokeToken({ refreshToken: "unknown", clientId: "client-app" });

  assert.equal(sessions.length, 1);
  assert.deepEqual(revokedIds, []);
  assert.deepEqual(auditRecords, []);
});

test("revokeToken never deletes another client's session", async () => {
  const { service, sessions, revokedIds, auditRecords } = buildServices();

  await service.revokeToken({ refreshToken: "refresh", clientId: "other-client" });

  assert.equal(sessions.length, 1);
  assert.deepEqual(revokedIds, []);
  assert.deepEqual(auditRecords, []);
});
