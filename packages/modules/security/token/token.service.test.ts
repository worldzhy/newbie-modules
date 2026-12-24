import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { UnauthorizedException } from "@nestjs/common";
import { decode, sign, verify } from "jsonwebtoken";
import { AccessTokenKeyConfig } from "./access-token-keyring";
import { TokenService } from "./token.service";

/**
 * R20-11: the refresh-token idempotency window needs the raw credential back,
 * but the database must not hold it. sealToken/openSealedToken provide a
 * reversible, domain-separated AES-256-GCM envelope; these tests pin the
 * round trip and the fail-closed paths.
 *
 * ADR-039: access tokens are RS256 and verified through the published public
 * key, so the access-token cases below pin the algorithm, the `kid` header and
 * the refusal paths (HS256, foreign key, unknown kid).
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
const RETIRED_KEYS = JSON.stringify([{ kid: "test-0", publicKey: RETIRED.publicKey }]);

const DEFAULT_SECRET = "d".repeat(40);

function buildTokenService(
  refreshSecret = "b".repeat(40),
  userAccess: Partial<AccessTokenKeyConfig> = {},
): TokenService {
  const config = {
    getOrThrow: () => ({
      defaultSecret: DEFAULT_SECRET,
      userAccess: {
        kid: "test-1",
        privateKey: CURRENT.privateKey,
        retiredPublicKeys: "",
        ...userAccess,
      },
      userRefresh: { secret: refreshSecret },
    }),
    // signIdToken reads the issuer at runtime (ADR-039 phase 2).
    get: (path: string) => (path === "modules.security.oidc.issuer" ? "https://api.example.test" : undefined),
  };
  return new TokenService(config as never);
}

test("a sealed token round-trips", () => {
  const tokenService = buildTokenService();
  const sealed = tokenService.sealToken("raw-refresh-token");
  assert.notEqual(sealed, "raw-refresh-token");
  assert.equal(tokenService.openSealedToken(sealed), "raw-refresh-token");
});

test("sealing the same token twice produces different ciphertext", () => {
  const tokenService = buildTokenService();
  assert.notEqual(tokenService.sealToken("raw"), tokenService.sealToken("raw"), "the IV must be random per seal");
});

test("a tampered sealed token is rejected", () => {
  const tokenService = buildTokenService();
  const sealed = tokenService.sealToken("raw-refresh-token");
  const parts = sealed.split(".");
  const payload = Buffer.from(parts[3], "base64url");
  payload[0] ^= 0xff;
  parts[3] = payload.toString("base64url");
  assert.throws(() => tokenService.openSealedToken(parts.join(".")), UnauthorizedException);
});

test("a sealed token cannot be opened with a different key", () => {
  const sealed = buildTokenService("b".repeat(40)).sealToken("raw");
  assert.throws(() => buildTokenService("c".repeat(40)).openSealedToken(sealed), UnauthorizedException);
});

test("malformed sealed values are rejected", () => {
  const tokenService = buildTokenService();
  for (const value of ["", "v1", "v1.a.b", "v2.a.b.c", "v1.!!!.!!!.!!!"]) {
    assert.throws(() => tokenService.openSealedToken(value), UnauthorizedException);
  }
});

// R33-04: TOTP secrets use their own key domain, so a database read yields
// ciphertext and the two sealed families cannot be swapped for one another.
test("a sealed TOTP secret round-trips", () => {
  const tokenService = buildTokenService();
  const sealed = tokenService.sealTotpSecret("JBSWY3DPEHPK3PXP");
  assert.notEqual(sealed, "JBSWY3DPEHPK3PXP");
  assert.equal(tokenService.openTotpSecret(sealed), "JBSWY3DPEHPK3PXP");
});

test("TOTP and refresh-token seals are not interchangeable", () => {
  const tokenService = buildTokenService();
  const sealedSecret = tokenService.sealTotpSecret("JBSWY3DPEHPK3PXP");
  const sealedToken = tokenService.sealToken("raw-refresh-token");

  assert.throws(() => tokenService.openSealedToken(sealedSecret), UnauthorizedException);
  assert.throws(() => tokenService.openTotpSecret(sealedToken), UnauthorizedException);
});

test("refresh tokens stay symmetric and round-trip", () => {
  const tokenService = buildTokenService();
  const refreshToken = tokenService.signUserRefreshToken({ userId: "user-1" });
  assert.equal(tokenService.verifyUserRefreshToken(refreshToken).userId, "user-1");
});

test("access tokens are signed with RS256 and carry the configured kid", () => {
  const token = buildTokenService().signUserAccessToken({ userId: "user-1", sessionId: 42, audience: "nw-web" });
  const header = decode(token, { complete: true })?.header;
  assert.equal(header?.alg, "RS256");
  assert.equal(header?.kid, "test-1");
});

test("an access token round-trips through verification", () => {
  const tokenService = buildTokenService();
  const token = tokenService.signUserAccessToken({ userId: "user-1", sessionId: 42, audience: "nw-web" });
  const payload = tokenService.verifyUserAccessToken(token);
  assert.equal(payload.userId, "user-1");
  assert.equal(payload.sid, 42);
  assert.equal(payload.aud, "nw-web");
});

test("an OAuth access token carries its client_id as the audience", () => {
  const tokenService = buildTokenService();
  const token = tokenService.signUserAccessToken({ userId: "user-1", sessionId: 42, audience: "ledger" });
  const payload = decode(token) as { aud: string };
  assert.equal(payload.aud, "ledger");
});

test("an HS256 access token is rejected even when it claims the current kid", () => {
  const forged = sign({ userId: "user-1", sid: 42 }, DEFAULT_SECRET, {
    subject: "USER_ACCESS_TOKEN",
    keyid: "test-1",
    expiresIn: "10m",
  });
  assert.throws(() => buildTokenService().verifyUserAccessToken(forged), UnauthorizedException);
});

test("an access token signed by a foreign key is rejected", () => {
  const forged = sign({ userId: "user-1", sid: 42 }, RETIRED.privateKey, {
    algorithm: "RS256",
    subject: "USER_ACCESS_TOKEN",
    keyid: "test-1",
    expiresIn: "10m",
  });
  assert.throws(() => buildTokenService().verifyUserAccessToken(forged), UnauthorizedException);
});

test("an access token whose kid is unknown is rejected", () => {
  const token = sign({ userId: "user-1", sid: 42 }, CURRENT.privateKey, {
    algorithm: "RS256",
    subject: "USER_ACCESS_TOKEN",
    keyid: "unknown",
    expiresIn: "10m",
  });
  assert.throws(() => buildTokenService().verifyUserAccessToken(token), UnauthorizedException);
});

test("a retired key still verifies its own tokens during the rotation window", () => {
  const tokenService = buildTokenService(undefined, { retiredPublicKeys: RETIRED_KEYS });
  const token = sign({ userId: "user-1", sid: 42 }, RETIRED.privateKey, {
    algorithm: "RS256",
    subject: "USER_ACCESS_TOKEN",
    keyid: "test-0",
    expiresIn: "10m",
  });
  assert.equal(tokenService.verifyUserAccessToken(token).userId, "user-1");
});

test("a missing access-token private key fails at construction", () => {
  assert.throws(() => buildTokenService(undefined, { privateKey: "" }), /userAccess\.privateKey must be set/);
});

test("a missing access-token kid fails at construction", () => {
  assert.throws(() => buildTokenService(undefined, { kid: "" }), /userAccess\.kid must be set/);
});

// OIDC phase 2: id_token signing (ADR-039).

test("an OIDC id_token is RS256, carries sub/aud/iss/nonce and verifies with the public key", () => {
  const tokenService = buildTokenService();
  const idToken = tokenService.signIdToken({ userId: "user-1", clientId: "ledger", nonce: "nonce-1" });

  const decoded = decode(idToken, { complete: true }) as {
    header: { alg: string; kid: string };
    payload: { sub: string; aud: string; iss: string; nonce?: string; exp?: number; iat?: number };
  };
  assert.equal(decoded.header.alg, "RS256");
  assert.equal(decoded.header.kid, "test-1");
  // sub must be the end-user id (not a token-type constant) — a hard OIDC Core requirement.
  assert.equal(decoded.payload.sub, "user-1");
  assert.equal(decoded.payload.aud, "ledger");
  assert.equal(decoded.payload.iss, "https://api.example.test");
  assert.equal(decoded.payload.nonce, "nonce-1");
  assert.ok(decoded.payload.exp, "id_token must carry an exp claim");
  assert.ok(decoded.payload.iat, "id_token must carry an iat claim");

  // This is exactly how a relying party verifies the signature with the public key (JWKS).
  const publicKey = createPublicKey(CURRENT.publicKey);
  const verified = verify(idToken, publicKey, { algorithms: ["RS256"] }) as { sub: string };
  assert.equal(verified.sub, "user-1");
});

test("an OIDC id_token omits the nonce claim when none is supplied", () => {
  const tokenService = buildTokenService();
  const idToken = tokenService.signIdToken({ userId: "user-1", clientId: "ledger" });
  const payload = decode(idToken) as { nonce?: string };
  assert.equal("nonce" in payload, false);
});

test("signIdToken fails closed when the issuer is not configured", () => {
  const config = {
    getOrThrow: () => ({
      defaultSecret: DEFAULT_SECRET,
      userAccess: { kid: "test-1", privateKey: CURRENT.privateKey, retiredPublicKeys: "" },
      userRefresh: { secret: "b".repeat(40) },
    }),
    get: () => undefined,
  };
  const tokenService = new TokenService(config as never);
  assert.throws(
    () => tokenService.signIdToken({ userId: "user-1", clientId: "ledger" }),
    /modules\.security\.oidc\.issuer is required/,
  );
});
