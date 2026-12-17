import { test } from "node:test";
import assert from "node:assert/strict";
import { CookieName } from "@modules/security/cookie/cookie.service";
import { LoginByNightwatchController } from "./login-by-nightwatch.controller";

test("Nightwatch callback rejects a state mismatch before exchanging the code", async () => {
  let exchanges = 0;
  const nightwatchAuthService = {
    exchangeCodeForIdentity: async () => {
      exchanges += 1;
      return null;
    },
  };
  const controller = new LoginByNightwatchController(nightwatchAuthService as never, null as never, null as never);
  const request = {
    cookies: {
      [CookieName.NIGHTWATCH_OAUTH_TRANSACTION]: JSON.stringify({
        state: "expected-state",
        verifier: "verifier",
        nonce: "nonce",
      }),
    },
    headers: {},
  };

  await assert.rejects(
    () => controller.nightwatchOAuthRedirect(request as never, null as never, "127.0.0.1", "code", "wrong-state"),
    /state verification failed/,
  );
  assert.equal(exchanges, 0);
});
