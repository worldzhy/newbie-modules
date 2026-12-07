import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, Server } from "node:http";
import { AddressInfo } from "node:net";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { sign } from "jsonwebtoken";
import { ConfigService } from "@nestjs/config";
import { UserStatus } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { ApprovedSubnetService } from "@modules/account/modules/approved-subnet/approved-subnet.service";
import { AuditLogService } from "@modules/audit/audit-log.service";
import { AuthService, PendingApprovalException } from "@modules/account/auth/auth.service";
import { NightwatchAuthService } from "./nightwatch-auth.service";

const CLIENT_ID = "test-client";
const CALLBACK_URL = "http://127.0.0.1:3100/auth/login-by-nightwatch/redirect";
const SUBJECT = "nightwatch-user-1";
const KEY_ID = "provider-key-1";
const signing = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const foreign = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

type TokenMode =
  | "valid"
  | "envelope"
  | "standard-error"
  | "missing-id-token"
  | "bad-nonce"
  | "bad-issuer"
  | "bad-audience"
  | "foreign-signature";

describe("Nightwatch OAuth relying party", () => {
  let server: Server;
  let issuer: string;
  let tokenMode: TokenMode;
  let tokenDelayMs: number;
  let currentNonce: string;
  let tokenRequestBody = "";
  let userinfoAuthorization = "";
  let userinfoSubject: string | undefined;
  let userinfoEmail: string | undefined;
  let userinfoEmailVerified: boolean;

  before(async () => {
    server = createServer(async (request, response) => {
      if (request.url === "/.well-known/openid-configuration") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            issuer,
            authorization_endpoint: `${issuer}/oauth/authorize`,
            token_endpoint: `${issuer}/oauth/token`,
            userinfo_endpoint: `${issuer}/userinfo`,
            jwks_uri: `${issuer}/.well-known/jwks.json`,
          }),
        );
        return;
      }
      if (request.url === "/.well-known/jwks.json") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            keys: [
              {
                ...createPublicKey(signing.publicKey).export({ format: "jwk" }),
                kid: KEY_ID,
                alg: "RS256",
                use: "sig",
              },
            ],
          }),
        );
        return;
      }
      if (request.url === "/oauth/token" && request.method === "POST") {
        let body = "";
        for await (const chunk of request) body += chunk;
        tokenRequestBody = body;
        if (tokenDelayMs) await new Promise((resolve) => setTimeout(resolve, tokenDelayMs));
        response.setHeader("content-type", "application/json");
        if (tokenMode === "standard-error") {
          response.statusCode = 400;
          response.end(JSON.stringify({ error: "invalid_grant", error_description: "code rejected" }));
          return;
        }
        if (tokenMode === "envelope") {
          response.end(JSON.stringify({ code: 0, error: null, data: { accessToken: "legacy-access" } }));
          return;
        }
        const idToken =
          tokenMode === "missing-id-token"
            ? undefined
            : sign(
                {
                  iss: tokenMode === "bad-issuer" ? `${issuer}/wrong` : issuer,
                  aud: tokenMode === "bad-audience" ? "another-client" : CLIENT_ID,
                  nonce: tokenMode === "bad-nonce" ? "wrong-nonce" : currentNonce,
                },
                tokenMode === "foreign-signature" ? foreign.privateKey : signing.privateKey,
                {
                  algorithm: "RS256",
                  keyid: KEY_ID,
                  subject: SUBJECT,
                  expiresIn: "10m",
                },
              );
        response.end(
          JSON.stringify({
            access_token: "upstream-access-token",
            refresh_token: "upstream-refresh-token",
            token_type: "Bearer",
            expires_in: 600,
            scope: "openid",
            ...(idToken ? { id_token: idToken } : {}),
          }),
        );
        return;
      }
      if (request.url === "/userinfo") {
        userinfoAuthorization = request.headers.authorization ?? "";
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            sub: userinfoSubject,
            ...(userinfoEmail ? { email: userinfoEmail, email_verified: userinfoEmailVerified } : {}),
            name: "Nightwatch User",
          }),
        );
        return;
      }
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  beforeEach(() => {
    tokenMode = "valid";
    tokenDelayMs = 0;
    currentNonce = "";
    tokenRequestBody = "";
    userinfoAuthorization = "";
    userinfoSubject = SUBJECT;
    userinfoEmail = "person@example.com";
    userinfoEmailVerified = true;
  });

  function createService(): NightwatchAuthService {
    const values: Record<string, string> = {
      "modules.account.nightwatchAuth.issuer": issuer,
      "modules.account.nightwatchAuth.clientId": CLIENT_ID,
      "modules.account.nightwatchAuth.callbackURL": CALLBACK_URL,
    };
    const config = { getOrThrow: (key: string) => values[key] } as ConfigService;
    return new NightwatchAuthService(
      config,
      null as unknown as PrismaService,
      null as unknown as ApprovedSubnetService,
      null as unknown as AuditLogService,
      null as unknown as AuthService,
    );
  }

  async function startExchange(service: NightwatchAuthService) {
    const { transaction } = await service.createAuthorizationRequest();
    currentNonce = transaction.nonce;
    return transaction;
  }

  it("uses standard PKCE form, validates the ID Token and reads verified userinfo", async () => {
    const service = createService();
    const { authorizeUrl, transaction } = await service.createAuthorizationRequest();
    currentNonce = transaction.nonce;
    assert.equal((await (service as any).discovery()).timeout, 10);
    const authorization = new URL(authorizeUrl);

    assert.equal(authorization.origin + authorization.pathname, `${issuer}/oauth/authorize`);
    assert.equal(authorization.searchParams.get("client_id"), CLIENT_ID);
    assert.equal(authorization.searchParams.get("redirect_uri"), CALLBACK_URL);
    assert.equal(authorization.searchParams.get("scope"), "openid");
    assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authorization.searchParams.get("state"), transaction.state);
    assert.equal(authorization.searchParams.get("nonce"), transaction.nonce);

    const identity = await service.exchangeCodeForIdentity("one-time-code", transaction);
    assert.deepEqual(identity, {
      subject: SUBJECT,
      email: "person@example.com",
      emailVerified: true,
      displayName: "Nightwatch User",
    });

    const tokenForm = new URLSearchParams(tokenRequestBody);
    assert.equal(tokenForm.get("grant_type"), "authorization_code");
    assert.equal(tokenForm.get("code"), "one-time-code");
    assert.equal(tokenForm.get("redirect_uri"), CALLBACK_URL);
    assert.equal(tokenForm.get("client_id"), CLIENT_ID);
    assert.equal(tokenForm.get("code_verifier"), transaction.verifier);
    assert.equal(userinfoAuthorization, "Bearer upstream-access-token");
  });

  for (const mode of [
    "envelope",
    "standard-error",
    "missing-id-token",
    "bad-nonce",
    "bad-issuer",
    "bad-audience",
    "foreign-signature",
  ] as const) {
    it(`rejects ${mode}`, async () => {
      tokenMode = mode;
      const service = createService();
      const transaction = await startExchange(service);
      assert.equal(await service.exchangeCodeForIdentity("one-time-code", transaction), null);
    });
  }

  it("rejects userinfo whose subject differs from the ID Token", async () => {
    userinfoSubject = "another-user";
    const service = createService();
    const transaction = await startExchange(service);
    assert.equal(await service.exchangeCodeForIdentity("one-time-code", transaction), null);
  });

  it("times out an unresponsive token endpoint", async () => {
    tokenDelayMs = 100;
    const service = createService();
    const transaction = await startExchange(service);
    (await (service as any).discovery()).timeout = 0.005;
    assert.equal(await service.exchangeCodeForIdentity("one-time-code", transaction), null);
  });
});

interface LoginHarnessOptions {
  linkedUser?: any;
  existingUser?: any;
}

function createLoginHarness(options: LoginHarnessOptions = {}) {
  const createdExternalIdentities: any[] = [];
  const createdUsers: any[] = [];
  const issuedSessions: any[] = [];
  const approvedSubnets: string[] = [];
  const loginFailures: any[] = [];
  const activeUser = options.linkedUser ??
    options.existingUser ?? {
      id: "host-user-1",
      email: "person@example.com",
      name: "Host User",
      status: UserStatus.ACTIVE,
    };

  const prisma: any = {
    accountExternalIdentity: {
      findUnique: async () => (options.linkedUser ? { user: options.linkedUser } : null),
      create: async ({ data }: any) => {
        createdExternalIdentities.push(data);
        return data;
      },
      update: async () => ({}),
    },
    user: {
      findUnique: async () => options.existingUser ?? null,
      create: async ({ data }: any) => {
        createdUsers.push(data);
        return { id: "pending-user-1", ...data };
      },
      update: async ({ data }: any) => ({ ...activeUser, ...data }),
    },
    $transaction: async (callback: (tx: any) => Promise<any>) => callback(prisma),
  };
  const authService = {
    issueLoginSession: async (params: any) => {
      const createdPendingUser = createdUsers.some(
        (user) => user.status === UserStatus.PENDING_APPROVAL && params.userId === "pending-user-1",
      );
      if (createdPendingUser) throw new PendingApprovalException();
      issuedSessions.push(params);
      return { token: "host-access-token", tokenExpiresInSeconds: 600 };
    },
  };
  const approvedSubnetService = {
    approveNewSubnet: async (userId: string) => {
      approvedSubnets.push(userId);
    },
  };
  const auditLogService = {
    record: async (_event: unknown, params: any) => {
      loginFailures.push(params);
    },
  };
  const config = {
    getOrThrow: (key: string) =>
      ({
        "modules.account.nightwatchAuth.issuer": "https://issuer.example",
        "modules.account.nightwatchAuth.clientId": CLIENT_ID,
        "modules.account.nightwatchAuth.callbackURL": CALLBACK_URL,
      })[key],
  } as ConfigService;
  const service = new NightwatchAuthService(
    config,
    prisma as PrismaService,
    approvedSubnetService as unknown as ApprovedSubnetService,
    auditLogService as unknown as AuditLogService,
    authService as unknown as AuthService,
  );
  return { service, createdExternalIdentities, createdUsers, issuedSessions, approvedSubnets, loginFailures };
}

const loginParams = {
  subject: SUBJECT,
  email: "person@example.com",
  emailVerified: true,
  displayName: "Nightwatch User",
  ipAddress: "127.0.0.1",
  userAgent: "test",
  response: null as any,
};

describe("Nightwatch account linking", () => {
  it("links an existing host account only when the upstream email is verified", async () => {
    const { service, createdExternalIdentities, issuedSessions } = createLoginHarness({
      existingUser: { id: "host-user-1", email: "person@example.com", name: "Host User", status: UserStatus.ACTIVE },
    });

    const result = await service.loginByNightwatch(loginParams);

    assert.ok("token" in result);
    assert.equal(result.token, "host-access-token");
    assert.equal(createdExternalIdentities[0].externalAccountId, SUBJECT);
    assert.equal(issuedSessions[0].userId, "host-user-1");
  });

  it("fails closed before linking or issuing a session when the email is unverified", async () => {
    const { service, createdExternalIdentities, issuedSessions, loginFailures } = createLoginHarness({
      existingUser: { id: "host-user-1", email: "person@example.com", name: "Host User", status: UserStatus.ACTIVE },
    });

    await assert.rejects(
      () => service.loginByNightwatch({ ...loginParams, emailVerified: false }),
      (error: any) => error.getResponse?.().error === "account-linking-required",
    );
    assert.deepEqual(createdExternalIdentities, []);
    assert.deepEqual(issuedSessions, []);
    assert.equal(loginFailures[0].actorId, "host-user-1");
    assert.equal(loginFailures[0].detail.reason, "account_linking_required");
  });

  it("keeps an existing external identity authoritative across later email changes", async () => {
    const linkedUser = { id: "host-user-1", email: "old@example.com", name: "Host User", status: UserStatus.ACTIVE };
    const { service, createdUsers, issuedSessions } = createLoginHarness({ linkedUser });

    const result = await service.loginByNightwatch({
      ...loginParams,
      email: "unverified-new@example.com",
      emailVerified: false,
    });

    assert.ok("token" in result);
    assert.equal(result.token, "host-access-token");
    assert.equal(issuedSessions[0].userId, linkedUser.id);
    assert.deepEqual(createdUsers, []);
  });

  it("creates a pending host user without issuing a session when no account is linked", async () => {
    const { service, createdUsers, approvedSubnets, issuedSessions } = createLoginHarness();

    await assert.rejects(() => service.loginByNightwatch(loginParams), PendingApprovalException);

    assert.equal(createdUsers[0].status, UserStatus.PENDING_APPROVAL);
    assert.equal(createdUsers[0].emails.create.isVerified, false);
    assert.deepEqual(approvedSubnets, ["pending-user-1"]);
    assert.deepEqual(issuedSessions, []);
  });

  it("does not invent an email binding when the provider omits email", async () => {
    const { service, createdUsers, createdExternalIdentities } = createLoginHarness();

    await assert.rejects(
      () => service.loginByNightwatch({ ...loginParams, email: undefined, emailVerified: false }),
      PendingApprovalException,
    );

    assert.equal(createdUsers[0].emails, undefined);
    assert.equal(createdExternalIdentities[0].externalAccountId, SUBJECT);
  });
});
