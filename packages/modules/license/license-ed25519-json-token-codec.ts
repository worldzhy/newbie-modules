import { createPrivateKey, createPublicKey, sign as signBytes, verify as verifyBytes } from "node:crypto";
import { LICENSE_TOKEN_SCHEMA_VERSION, type LicenseTokenClaims, type LicenseTokenCodec } from "./license-token-claims";
import type { LicenseTokenFormatValue } from "./license.constants";

/**
 * `ED25519_JSON_V1` codec (ADR-103 D3).
 *
 * Wire shape: `v1.<payload>.<signature>` where both halves are base64url
 * without padding and the signature covers the raw payload bytes (the UTF-8
 * JSON document itself), not the token text. Field order is fixed and matches
 * the payload contract, so the same claims always serialize to the same bytes.
 */

export const ED25519_JSON_V1_TOKEN_FORMAT: LicenseTokenFormatValue = "ED25519_JSON_V1";
const FORMAT_TAG = "v1";
const ED25519_PUBLIC_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
/** DER prefix of an Ed25519 SubjectPublicKeyInfo; the last 32 bytes are the raw key. */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** Serialize claims into the exact payload bytes the signature covers. */
export function serializeEd25519JsonV1Payload(claims: LicenseTokenClaims): Buffer {
  const payload = {
    schemaVersion: claims.schemaVersion,
    licenseId: claims.licenseId,
    deviceId: claims.deviceId,
    fingerprint: claims.fingerprint,
    issuedAt: claims.issuedAt,
    expiresAt: claims.expiresAt,
    tokenTtlHours: claims.tokenTtlHours,
    minAppVersion: claims.minAppVersion,
    entitlements: claims.entitlements,
    keyWrap: claims.keyWrap,
  };
  return Buffer.from(JSON.stringify(payload), "utf8");
}

export class Ed25519JsonTokenCodec implements LicenseTokenCodec {
  readonly format: LicenseTokenFormatValue = ED25519_JSON_V1_TOKEN_FORMAT;

  sign(claims: LicenseTokenClaims, privateKeyDer: Buffer): string {
    const payload = serializeEd25519JsonV1Payload(claims);
    const privateKey = createPrivateKey({ key: privateKeyDer, format: "der", type: "pkcs8" });
    const signature = signBytes(null, payload, privateKey);
    return `${FORMAT_TAG}.${payload.toString("base64url")}.${signature.toString("base64url")}`;
  }
}

/**
 * Verification helper mirroring the consumer's offline verifier. Production
 * issuance never verifies; tests and cross-checks use it to prove a signed
 * token round-trips under the delivered raw public key (lowercase hex).
 */
export function verifyEd25519JsonV1Token(token: string, publicKeyHex: string): LicenseTokenClaims {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("License token must have exactly three dot-separated parts.");
  }
  const [tag, payloadPart, signaturePart] = parts;
  if (tag !== FORMAT_TAG) {
    throw new Error(`Unknown license token format tag '${tag}'.`);
  }
  const payload = Buffer.from(payloadPart, "base64url");
  const signature = Buffer.from(signaturePart, "base64url");
  if (signature.length !== ED25519_SIGNATURE_BYTES) {
    throw new Error("License token signature must be 64 bytes.");
  }
  const rawPublicKey = Buffer.from(publicKeyHex, "hex");
  if (rawPublicKey.length !== ED25519_PUBLIC_KEY_BYTES) {
    throw new Error("License public key must be 32 raw bytes (64 hex characters).");
  }
  const publicKey = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, rawPublicKey]),
    format: "der",
    type: "spki",
  });
  if (!verifyBytes(null, payload, publicKey, signature)) {
    throw new Error("License token signature does not match the public key.");
  }
  const claims = JSON.parse(payload.toString("utf8")) as LicenseTokenClaims;
  if (claims.schemaVersion !== LICENSE_TOKEN_SCHEMA_VERSION) {
    throw new Error(`Unsupported license token schemaVersion '${claims.schemaVersion}'.`);
  }
  return claims;
}
