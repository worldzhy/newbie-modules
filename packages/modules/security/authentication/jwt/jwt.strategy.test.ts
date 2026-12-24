import assert from "node:assert/strict";
import { test } from "node:test";
import { NewbieException, NewbieExceptionType, newbieExceptionCode } from "@devbie/newbie/exceptions/newbie.exception";
import type { Request } from "express";
import { JwtStrategy } from "./jwt.strategy";
import type { ResolvedAccessTokenSession } from "../../ports/access-token-session.resolver";

const req = { headers: { authorization: "Bearer signed-token" }, cookies: {} } as Request;

const invalidAudience = (error: unknown) =>
  error instanceof NewbieException &&
  error.getStatus() === 401 &&
  (error.getResponse() as { code: number }).code === newbieExceptionCode(NewbieExceptionType.Session_Revoked);

function validate(session: ResolvedAccessTokenSession, payload: { userId?: string; sid?: number; aud?: string }) {
  // Calls validate directly: passport-jwt owns signature verification, so this focuses on the
  // live-session and aud binding.
  const strategy = {
    sessionResolver: { resolve: async () => session },
  } as unknown as JwtStrategy;
  return JwtStrategy.prototype.validate.call(strategy, req, payload);
}

const session = (over: Partial<ResolvedAccessTokenSession> = {}): ResolvedAccessTokenSession => ({
  userId: "user-1",
  sessionId: 1,
  roles: [],
  oauthScope: null,
  oauthClientId: null,
  ...over,
});

test("JWT authentication accepts nw-web for a first-party web session", async () => {
  const user = await validate(session(), { sid: 1, aud: "nw-web" });
  assert.equal(user.userId, "user-1");
  assert.equal(user.oauthScope, null);
});

test("JWT authentication accepts the matching client_id for an OAuth session", async () => {
  const user = await validate(session({ oauthClientId: "ledger", oauthScope: "openid account.read" }), {
    sid: 1,
    aud: "ledger",
  });
  assert.equal(user.oauthScope, "openid account.read");
});

test("JWT authentication rejects an access token without aud", async () => {
  await assert.rejects(() => validate(session(), { sid: 1 }), invalidAudience);
});

test("JWT authentication rejects an audience that does not match the live session", async () => {
  await assert.rejects(
    () => validate(session({ oauthClientId: "ledger", oauthScope: "openid" }), { sid: 1, aud: "other-client" }),
    invalidAudience,
  );
  await assert.rejects(() => validate(session(), { sid: 1, aud: "ledger" }), invalidAudience);
});
