import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import {
  serializeEd25519JsonV1Payload,
  Ed25519JsonTokenCodec,
  verifyEd25519JsonV1Token,
} from "./license-ed25519-json-token-codec";
import { resolveLicenseTokenCodec, UnsupportedLicenseTokenFormatError } from "./license-token-codec";
import type { LicenseTokenClaims } from "./license-token-claims";

/**
 * The fixture mirrors the consumer's frozen verifier tests: the same seed
 * (`[7u8; 32]`), the same claims and the same camelCase payload bytes, so a
 * token produced here verifies under a client that only embeds the raw 32-byte
 * public key.
 */
const SEED = Buffer.alloc(32, 7);
const OTHER_SEED = Buffer.alloc(32, 9);
/** Ed25519 PKCS#8 v1 prefix (RFC 8410) followed by the 32-byte seed. */
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function privateKeyDer(seed: Buffer): Buffer {
  return Buffer.concat([PKCS8_ED25519_PREFIX, seed]);
}

function publicKeyHex(seed: Buffer): string {
  const privateKey = createPrivateKey({ key: privateKeyDer(seed), format: "der", type: "pkcs8" });
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return spki.subarray(spki.length - 32).toString("hex");
}

const CLAIMS: LicenseTokenClaims = {
  schemaVersion: 1,
  licenseId: "lic-1",
  deviceId: "device-1",
  fingerprint: "machine-a",
  issuedAt: 1_700_000_000,
  expiresAt: 1_700_086_400,
  tokenTtlHours: 72,
  minAppVersion: "0.1.0",
  entitlements: ["licensed.run"],
  keyWrap: "AAAA",
};

const EXPECTED_PAYLOAD =
  '{"schemaVersion":1,"licenseId":"lic-1","deviceId":"device-1","fingerprint":"machine-a","issuedAt":1700000000,' +
  '"expiresAt":1700086400,"tokenTtlHours":72,"minAppVersion":"0.1.0","entitlements":["licensed.run"],"keyWrap":"AAAA"}';

test("the payload serializes to the frozen camelCase JSON bytes in fixed field order", () => {
  assert.equal(serializeEd25519JsonV1Payload(CLAIMS).toString("utf8"), EXPECTED_PAYLOAD);
});

test("a signed token has three base64url parts and verifies under the raw public key", () => {
  const codec = new Ed25519JsonTokenCodec();
  const token = codec.sign(CLAIMS, privateKeyDer(SEED));

  const parts = token.split(".");
  assert.equal(parts.length, 3);
  assert.equal(parts[0], "v1");
  for (const part of [parts[1], parts[2]]) {
    assert.match(part, /^[A-Za-z0-9_-]+$/);
  }
  assert.equal(Buffer.from(parts[1], "base64url").toString("utf8"), EXPECTED_PAYLOAD);
  assert.equal(Buffer.from(parts[2], "base64url").length, 64);

  const verified = verifyEd25519JsonV1Token(token, publicKeyHex(SEED));
  assert.deepEqual(verified, CLAIMS);
});

test("the signature covers the raw payload bytes, not the token text", () => {
  const codec = new Ed25519JsonTokenCodec();
  const token = codec.sign(CLAIMS, privateKeyDer(SEED));
  const [, payloadPart, signaturePart] = token.split(".");

  const edited = serializeEd25519JsonV1Payload({ ...CLAIMS, expiresAt: CLAIMS.expiresAt + 86_400 });
  const forged = `v1.${edited.toString("base64url")}.${signaturePart}`;
  assert.throws(() => verifyEd25519JsonV1Token(forged, publicKeyHex(SEED)));

  const otherToken = codec.sign(CLAIMS, privateKeyDer(OTHER_SEED));
  assert.notEqual(otherToken, token);
  assert.throws(() => verifyEd25519JsonV1Token(otherToken, publicKeyHex(SEED)));
  assert.ok(Buffer.from(payloadPart, "base64url").length > 0);
});

test("verification rejects malformed tokens and unknown schema versions", () => {
  const codec = new Ed25519JsonTokenCodec();
  const token = codec.sign(CLAIMS, privateKeyDer(SEED));
  const publicKey = publicKeyHex(SEED);

  for (const raw of ["", "v1", "v1.only-two-parts", "v1.a.b.c", `v2.${token.split(".")[1]}.${token.split(".")[2]}`]) {
    assert.throws(() => verifyEd25519JsonV1Token(raw, publicKey));
  }

  const newer = codec.sign({ ...CLAIMS, schemaVersion: 2 }, privateKeyDer(SEED));
  assert.throws(() => verifyEd25519JsonV1Token(newer, publicKey));
});

test("the codec registry resolves ED25519_JSON_V1 and fails closed on unknown formats", () => {
  assert.equal(resolveLicenseTokenCodec("ED25519_JSON_V1").format, "ED25519_JSON_V1");
  assert.throws(() => resolveLicenseTokenCodec("JWT_RS256"), UnsupportedLicenseTokenFormatError);
});
