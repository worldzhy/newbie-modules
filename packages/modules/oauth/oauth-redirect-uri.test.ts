import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { CreateOAuthClientDto } from "./oauth.dto";

describe("CreateOAuthClientDto.redirectUris", () => {
  const base = {
    clientId: "client-app",
    redirectUris: [] as string[],
    scopes: ["account.read"],
  };

  async function getRedirectErrors(uris: string[]) {
    const dto = plainToInstance(CreateOAuthClientDto, {
      ...base,
      redirectUris: uris,
    });
    const errors = await validate(dto);
    const redirectErrors = errors.find((e) => e.property === "redirectUris");
    return redirectErrors?.constraints ?? {};
  }

  it("accepts a native app scheme like com.example.app://oauth/callback", async () => {
    const constraints = await getRedirectErrors(["com.example.app://oauth/callback"]);
    assert.deepEqual(constraints, {});
  });

  it("accepts https web redirects", async () => {
    const constraints = await getRedirectErrors(["https://app.example.com/callback"]);
    assert.deepEqual(constraints, {});
  });

  it("accepts http://localhost for dev", async () => {
    const constraints = await getRedirectErrors(["http://localhost:3000/callback"]);
    assert.deepEqual(constraints, {});
  });

  it("accepts http://127.0.0.1 for dev", async () => {
    const constraints = await getRedirectErrors(["http://127.0.0.1:8080/callback"]);
    assert.deepEqual(constraints, {});
  });

  it("rejects http on a non-localhost host", async () => {
    const constraints = await getRedirectErrors(["http://nw.example.com/callback"]);
    assert.notDeepEqual(constraints, {});
  });

  it("rejects URLs with userinfo", async () => {
    const constraints = await getRedirectErrors(["https://user:pass@app.example.com/callback"]);
    assert.notDeepEqual(constraints, {});
  });

  it("rejects URLs with fragments", async () => {
    const constraints = await getRedirectErrors(["com.example.app://oauth/callback#fragment"]);
    assert.notDeepEqual(constraints, {});
  });

  it("rejects relative paths", async () => {
    const constraints = await getRedirectErrors(["/oauth/callback"]);
    assert.notDeepEqual(constraints, {});
  });

  it("rejects a native scheme without //", async () => {
    const constraints = await getRedirectErrors(["com.example.app:oauth/callback"]);
    assert.notDeepEqual(constraints, {});
  });

  it("accepts mixed web and native URIs", async () => {
    const constraints = await getRedirectErrors([
      "com.example.app://oauth/callback",
      "https://app.example.com/callback",
    ]);
    assert.deepEqual(constraints, {});
  });
});
