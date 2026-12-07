import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, Server } from "node:http";
import { AddressInfo } from "node:net";
import { ConfigService } from "@nestjs/config";
import { exportJWK, generateKeyPair, JWK, SignJWT } from "jose";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { ApprovedSubnetService } from "@modules/account/modules/approved-subnet/approved-subnet.service";
import { AuditLogService } from "@modules/audit/audit-log.service";
import { AuthService } from "@modules/account/auth/auth.service";
import { NightwatchAuthService } from "./nightwatch-auth.service";

const CLIENT_ID = "test-client";
const CALLBACK_URL = "http://127.0.0.1:3100/auth/login-by-nightwatch/redirect";

describe("Nightwatch OAuth/OIDC relying party", () => {
  let server: Server;
  let issuer: string;
  let privateKey: CryptoKey;
  let publicJwk: JWK;
  let signedNonce: string;
  let tokenAudience = CLIENT_ID;
  let userinfoSubject = "nightwatch-user-1";
  let tokenRequestBody = "";
  let userinfoAuthorization = "";

  before(async () => {
    const keyPair = await generateKeyPair("RS256");
    privateKey = keyPair.privateKey;
    publicJwk = { ...(await exportJWK(keyPair.publicKey)), kid: "test-key", alg: "RS256", use: "sig" };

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
        response.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }
      if (request.url === "/oauth/token" && request.method === "POST") {
        let body = "";
        for await (const chunk of request) body += chunk;
        tokenRequestBody = body;
        const idToken = await new SignJWT({ sub: "nightwatch-user-1", nonce: signedNonce })
          .setProtectedHeader({ alg: "RS256", kid: "test-key" })
          .setIssuer(issuer)
          .setAudience(tokenAudience)
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(privateKey);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ code: 0, error: null, data: { accessToken: "upstream-access-token", idToken } }));
        return;
      }
      if (request.url === "/userinfo") {
        userinfoAuthorization = request.headers.authorization ?? "";
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ sub: userinfoSubject, email: "person@example.com", name: "Nightwatch User" }));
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

  it("uses PKCE and establishes identity from verified ID token and matching userinfo", async () => {
    const service = createService();
    const { authorizeUrl, transaction } = await service.createAuthorizationRequest();
    signedNonce = transaction.nonce;
    tokenAudience = CLIENT_ID;
    userinfoSubject = "nightwatch-user-1";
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
      subject: "nightwatch-user-1",
      email: "person@example.com",
      displayName: "Nightwatch User",
    });

    const tokenForm = new URLSearchParams(tokenRequestBody);
    assert.equal(tokenForm.get("grantType"), "authorization_code");
    assert.equal(tokenForm.get("code"), "one-time-code");
    assert.equal(tokenForm.get("redirectUri"), CALLBACK_URL);
    assert.equal(tokenForm.get("clientId"), CLIENT_ID);
    assert.equal(tokenForm.get("codeVerifier"), transaction.verifier);
    assert.equal(userinfoAuthorization, "Bearer upstream-access-token");
  });

  it("rejects an ID token with an unexpected nonce", async () => {
    const service = createService();
    const { transaction } = await service.createAuthorizationRequest();
    signedNonce = "different-nonce";
    tokenAudience = CLIENT_ID;
    userinfoSubject = "nightwatch-user-1";

    assert.equal(await service.exchangeCodeForIdentity("one-time-code", transaction), null);
  });

  it("rejects an ID token issued to another client", async () => {
    const service = createService();
    const { transaction } = await service.createAuthorizationRequest();
    signedNonce = transaction.nonce;
    tokenAudience = "another-client";
    userinfoSubject = "nightwatch-user-1";

    assert.equal(await service.exchangeCodeForIdentity("one-time-code", transaction), null);
  });

  it("rejects userinfo belonging to another subject", async () => {
    const service = createService();
    const { transaction } = await service.createAuthorizationRequest();
    signedNonce = transaction.nonce;
    tokenAudience = CLIENT_ID;
    userinfoSubject = "another-user";

    assert.equal(await service.exchangeCodeForIdentity("one-time-code", transaction), null);
  });
});
