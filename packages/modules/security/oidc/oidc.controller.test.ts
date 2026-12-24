import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { sign, verify } from "jsonwebtoken";
import type { Response } from "express";
import { OidcController } from "./oidc.controller";
import type { OpenIdConfiguration } from "./oidc.controller";
import type { AccessTokenJwk } from "../token/access-token-keyring";

/**
 * ADR-039 phase 1: a relying party discovers the issuer, the endpoints and the
 * signing keys from these two unauthenticated documents. The tests pin the
 * document shapes and the fact that the published JWK really verifies a token
 * signed with the configured private key.
 */

const CURRENT = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const RETIRED = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function buildController(options: { issuer?: string; retiredPublicKeys?: string } = {}): OidcController {
  const config = {
    getOrThrow: (path: string) => {
      assert.equal(path, "modules.security.token");
      return {
        userAccess: {
          kid: "test-1",
          privateKey: CURRENT.privateKey,
          retiredPublicKeys: options.retiredPublicKeys ?? "",
        },
      };
    },
    get: (path: string) => {
      assert.equal(path, "modules.security.oidc.issuer");
      return "issuer" in options ? options.issuer : "https://api.example.test";
    },
  };
  return new OidcController(config as never);
}

function captureJson<T>(invoke: (response: Response) => void): T {
  let body!: T;
  const response = {
    json(value: T): void {
      body = value;
    },
  };
  invoke(response as unknown as Response);
  return body;
}

test("discovery derives absolute endpoints from the issuer", () => {
  const configuration = captureJson<OpenIdConfiguration>((response) =>
    buildController({ issuer: "https://api.example.test/" }).getConfiguration(response),
  );

  assert.equal(configuration.issuer, "https://api.example.test");
  assert.equal(configuration.authorization_endpoint, "https://api.example.test/oauth/authorize");
  assert.equal(configuration.token_endpoint, "https://api.example.test/oauth/token");
  assert.equal(configuration.revocation_endpoint, "https://api.example.test/oauth/revoke");
  assert.equal(configuration.jwks_uri, "https://api.example.test/.well-known/jwks.json");
  assert.deepEqual(configuration.response_types_supported, ["code"]);
  assert.deepEqual(configuration.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(configuration.token_endpoint_auth_methods_supported, ["none"]);
  assert.deepEqual(configuration.revocation_endpoint_auth_methods_supported, ["none"]);
  assert.deepEqual(configuration.subject_types_supported, ["public"]);
  assert.deepEqual(configuration.id_token_signing_alg_values_supported, ["RS256"]);
  // Phase 2 (ADR-039): discovery must declare the openid scope, the userinfo endpoint and the
  // supported claims.
  assert.deepEqual(configuration.scopes_supported, ["openid", "account.read"]);
  assert.equal(configuration.userinfo_endpoint, "https://api.example.test/userinfo");
  assert.ok(configuration.claims_supported.includes("sub"));
  assert.ok(configuration.claims_supported.includes("nonce"));
  assert.ok(configuration.claims_supported.includes("email_verified"));
});

test("a missing issuer fails closed instead of serving relative endpoints", () => {
  assert.throws(() => buildController({ issuer: "  " }), /modules\.security\.oidc\.issuer must be set/);
});

test("jwks publishes the current signing key as an RS256 signature key", () => {
  const { keys } = captureJson<{ keys: readonly AccessTokenJwk[] }>((response) => buildController().getJwks(response));

  assert.equal(keys.length, 1);
  const [key] = keys;
  assert.equal(key.kty, "RSA");
  assert.equal(key.kid, "test-1");
  assert.equal(key.alg, "RS256");
  assert.equal(key.use, "sig");
  assert.ok(key.n && key.e, "the JWK must carry the RSA modulus and exponent");
  // Public material only: a published JWK must never leak the private exponent.
  assert.equal("d" in key, false);
});

test("the published JWK verifies a token signed with the configured private key", () => {
  const { keys } = captureJson<{ keys: readonly AccessTokenJwk[] }>((response) => buildController().getJwks(response));
  const [jwk] = keys;
  const publicKey = createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" });
  const token = sign({ userId: "user-1", sid: 42 }, CURRENT.privateKey, {
    algorithm: "RS256",
    subject: "USER_ACCESS_TOKEN",
    keyid: jwk.kid,
    expiresIn: "10m",
  });

  const payload = verify(token, publicKey, { algorithms: ["RS256"] }) as { userId: string };
  assert.equal(payload.userId, "user-1");
});

test("jwks keeps retired keys published for the rotation window", () => {
  const { keys } = captureJson<{ keys: readonly AccessTokenJwk[] }>((response) =>
    buildController({
      retiredPublicKeys: JSON.stringify([{ kid: "test-0", publicKey: RETIRED.publicKey }]),
    }).getJwks(response),
  );

  assert.deepEqual(
    keys.map((key) => key.kid),
    ["test-1", "test-0"],
  );
});

test("a malformed retired-key list fails at construction", () => {
  assert.throws(() => buildController({ retiredPublicKeys: "not-json" }), /retiredPublicKeys must be a JSON array/);
});
