import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { BadRequestException, Module, ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import type { AddressInfo } from "node:net";
import { HttpResponseInterceptor } from "@devbie/newbie/interceptors/http-response.interceptor";
import { HttpExceptionFilter } from "@devbie/newbie/exception-filters/http.exception-filter";
import { OAuthController } from "./oauth.controller";
import { OAuthService } from "./oauth.service";
import { OAuthTokenRequestDto, RevokeOAuthTokenDto } from "./oauth.dto";

const exchanged: any[] = [];
const refreshed: any[] = [];
const revoked: any[] = [];
let rejectRefresh = false;

const oauthService = {
  listClients: async () => [],
  exchangeCodeForToken: async (params: any) => {
    exchanged.push(params);
    return {
      accessToken: "access-token",
      refreshToken: "refresh-token",
      expiresIn: 600,
      scope: "openid",
      idToken: "id-token",
    };
  },
  refreshTokenGrant: async (params: any) => {
    refreshed.push(params);
    if (rejectRefresh) {
      throw new BadRequestException({ error: "invalid_grant", error_description: "refresh token is invalid" });
    }
    return { accessToken: "new-access", refreshToken: "new-refresh", expiresIn: 600, scope: "openid" };
  },
  revokeToken: async (params: any) => {
    revoked.push(params);
  },
};

@Module({ controllers: [OAuthController], providers: [{ provide: OAuthService, useValue: oauthService }] })
class OAuthHttpTestModule {}

describe("OAuth protocol HTTP boundary", () => {
  let app: INestApplication;
  let baseUrl: string;

  before(async () => {
    // tsx does not emit design-time metadata; supply the metadata Nest's production compiler emits.
    Reflect.defineMetadata("design:paramtypes", [OAuthService], OAuthController);
    Reflect.defineMetadata(
      "design:paramtypes",
      [OAuthTokenRequestDto, String, String, Object],
      OAuthController.prototype,
      "exchangeCode",
    );
    Reflect.defineMetadata(
      "design:paramtypes",
      [RevokeOAuthTokenDto, String, String, Object],
      OAuthController.prototype,
      "revoke",
    );
    app = await NestFactory.create(OAuthHttpTestModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidUnknownValues: true }));
    app.useGlobalInterceptors(new HttpResponseInterceptor());
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0, "127.0.0.1");
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  after(async () => {
    await app.close();
  });

  beforeEach(() => {
    exchanged.length = 0;
    refreshed.length = 0;
    revoked.length = 0;
    rejectRefresh = false;
  });

  it("accepts snake_case form and returns raw token JSON without an envelope", async () => {
    const response = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "oauth-contract-test" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: "client-app",
        code: "one-time-code",
        redirect_uri: "client-app://oauth/callback",
        code_verifier: "verifier",
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("pragma"), "no-cache");
    assert.deepEqual(body, {
      access_token: "access-token",
      refresh_token: "refresh-token",
      token_type: "Bearer",
      expires_in: 600,
      scope: "openid",
      id_token: "id-token",
    });
    assert.deepEqual(exchanged[0], {
      code: "one-time-code",
      redirectUri: "client-app://oauth/callback",
      clientId: "client-app",
      codeVerifier: "verifier",
      ipAddress: "127.0.0.1",
      userAgent: "oauth-contract-test",
    });
  });

  it("returns standard top-level errors through the global exception chain", async () => {
    rejectRefresh = true;
    const response = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: "client-app", refresh_token: "stale" }),
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.deepEqual(body, { error: "invalid_grant", error_description: "refresh token is invalid" });
    assert.equal("data" in body, false);
    assert.equal("code" in body, false);
  });

  it("serializes validation failures as invalid_request rather than a business envelope", async () => {
    const response = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: "client-app" }),
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.error, "invalid_request");
    assert.equal(typeof body.error_description, "string");
    assert.equal("data" in body, false);
  });

  it("revokes with client_id and no bearer token, returning an empty HTTP 200", async () => {
    const response = await fetch(`${baseUrl}/oauth/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: "refresh-token", token_type_hint: "refresh_token", client_id: "client-app" }),
    });

    assert.equal(response.status, 200);
    assert.equal(await response.text(), "");
    assert.equal(revoked[0].refreshToken, "refresh-token");
    assert.equal(revoked[0].clientId, "client-app");
  });

  it("keeps IAM management responses inside the normal business envelope", async () => {
    const response = await fetch(`${baseUrl}/iam/oauth-clients`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body, { code: 0, error: null, data: [] });
  });
});
