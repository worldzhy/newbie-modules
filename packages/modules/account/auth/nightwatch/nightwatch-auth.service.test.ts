import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, Server } from "node:http";
import { AddressInfo } from "node:net";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { ApprovedSubnetService } from "@modules/account/modules/approved-subnet/approved-subnet.service";
import { AuditLogService } from "@modules/audit/audit-log.service";
import { AuthService } from "@modules/account/auth/auth.service";
import { NightwatchAuthService } from "./nightwatch-auth.service";

const CLIENT_ID = "test-client";
const CALLBACK_URL = "http://127.0.0.1:3100/auth/login-by-nightwatch/redirect";

describe("Nightwatch OAuth relying party", () => {
  let server: Server;
  let issuer: string;
  let returnAccessToken = true;
  let userinfoSubject: string | undefined = "nightwatch-user-1";
  let tokenRequestBody = "";
  let userinfoAuthorization = "";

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
          }),
        );
        return;
      }
      if (request.url === "/oauth/token" && request.method === "POST") {
        let body = "";
        for await (const chunk of request) body += chunk;
        tokenRequestBody = body;
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            code: 0,
            error: null,
            data: { accessToken: returnAccessToken ? "upstream-access-token" : undefined },
          }),
        );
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

  it("uses PKCE and establishes identity from access-token userinfo without an ID token", async () => {
    returnAccessToken = true;
    userinfoSubject = "nightwatch-user-1";
    const service = createService();
    const { authorizeUrl, transaction } = await service.createAuthorizationRequest();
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

  it("rejects a token response without an access token", async () => {
    returnAccessToken = false;
    userinfoSubject = "nightwatch-user-1";
    const service = createService();
    const { transaction } = await service.createAuthorizationRequest();

    assert.equal(await service.exchangeCodeForIdentity("one-time-code", transaction), null);
  });

  it("rejects userinfo without a subject", async () => {
    returnAccessToken = true;
    userinfoSubject = undefined;
    const service = createService();
    const { transaction } = await service.createAuthorizationRequest();

    assert.equal(await service.exchangeCodeForIdentity("one-time-code", transaction), null);
  });
});
