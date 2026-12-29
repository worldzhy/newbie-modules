import {
  LICENSE_MIN_APP_VERSION_PATTERN,
  LICENSE_PRODUCT_KEY_MAX_LENGTH,
  LICENSE_PRODUCT_KEY_PATTERN,
  LICENSE_TERMS,
  LICENSE_TOKEN_TTL_HOURS_MAX,
  type LicenseTermValue,
} from "./license.constants";

const BASE64URL_NO_PAD_PATTERN = /^[A-Za-z0-9_-]+$/;
const KEY_WRAP_BYTES = 32;

/** Dotted numeric version: one or more decimal segments joined by dots. */
export function isDottedNumericVersion(value: string): boolean {
  return LICENSE_MIN_APP_VERSION_PATTERN.test(value);
}

/** Product keys are lowercase words joined by hyphens and bounded in length. */
export function isValidProductKey(value: string): boolean {
  return value.length <= LICENSE_PRODUCT_KEY_MAX_LENGTH && LICENSE_PRODUCT_KEY_PATTERN.test(value);
}

/** Whether the value names a self-service plan term. */
export function isLicenseTerm(value: string): value is LicenseTermValue {
  return (LICENSE_TERMS as readonly string[]).includes(value);
}

/**
 * `keyWrap` is an opaque claim to this module: empty means "no wrapped key",
 * otherwise it must be base64url without padding that decodes to exactly 32
 * bytes (the round trip rejects non-canonical encodings and stray characters).
 */
export function isValidKeyWrap(value: string): boolean {
  if (value === "") return true;
  if (!BASE64URL_NO_PAD_PATTERN.test(value)) return false;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === KEY_WRAP_BYTES && decoded.toString("base64url") === value;
}

export interface LicenseSettingsInput {
  expiresAt: Date;
  tokenTtlHours: number;
  minAppVersion: string;
  entitlements: string[];
  maxDevices: number;
}

/** Problems with the persisted license fields; empty means valid. */
export function licenseSettingsProblems(settings: LicenseSettingsInput): string[] {
  const problems: string[] = [];
  if (!(settings.expiresAt instanceof Date) || Number.isNaN(settings.expiresAt.getTime())) {
    problems.push("expiresAt must be a valid date");
  }
  if (!Number.isInteger(settings.tokenTtlHours) || settings.tokenTtlHours <= 0) {
    problems.push("tokenTtlHours must be a positive integer");
  }
  if (settings.tokenTtlHours > LICENSE_TOKEN_TTL_HOURS_MAX) {
    problems.push(`tokenTtlHours must not exceed ${LICENSE_TOKEN_TTL_HOURS_MAX}`);
  }
  if (!isDottedNumericVersion(settings.minAppVersion)) {
    problems.push("minAppVersion must be a dotted numeric version such as 0.1.0");
  }
  if (
    !Array.isArray(settings.entitlements) ||
    settings.entitlements.some((entitlement) => typeof entitlement !== "string")
  ) {
    problems.push("entitlements must be an array of strings");
  }
  if (!Number.isInteger(settings.maxDevices) || settings.maxDevices < 1) {
    problems.push("maxDevices must be a positive integer");
  }
  return problems;
}

export interface LicenseTokenClaimsShape {
  schemaVersion: number;
  licenseId: string;
  deviceId: string;
  fingerprint: string;
  issuedAt: number;
  expiresAt: number;
  tokenTtlHours: number;
  minAppVersion: string;
  entitlements: string[];
  keyWrap: string;
}

/**
 * Pre-sign validation (ADR-103 D3): a claim set that fails any rule is refused
 * before a signature exists, so a malformed database row cannot mint a token
 * the client would reject later.
 */
export function licenseTokenClaimsProblems(claims: LicenseTokenClaimsShape): string[] {
  const problems: string[] = [];
  if (!Number.isInteger(claims.schemaVersion) || claims.schemaVersion <= 0) {
    problems.push("schemaVersion must be a positive integer");
  }
  if (claims.licenseId.trim().length === 0) problems.push("licenseId must not be empty");
  if (claims.deviceId.trim().length === 0) problems.push("deviceId must not be empty");
  if (claims.fingerprint.trim().length === 0) problems.push("fingerprint must not be empty");
  if (!Number.isInteger(claims.issuedAt) || claims.issuedAt <= 0) {
    problems.push("issuedAt must be a positive epoch-second integer");
  }
  if (!Number.isInteger(claims.expiresAt) || claims.expiresAt <= 0) {
    problems.push("expiresAt must be a positive epoch-second integer");
  }
  if (claims.expiresAt <= claims.issuedAt) {
    problems.push("expiresAt must be later than issuedAt");
  }
  if (!Number.isInteger(claims.tokenTtlHours) || claims.tokenTtlHours <= 0) {
    problems.push("tokenTtlHours must be a positive integer");
  }
  if (!isDottedNumericVersion(claims.minAppVersion)) {
    problems.push("minAppVersion must be a dotted numeric version such as 0.1.0");
  }
  if (
    !Array.isArray(claims.entitlements) ||
    claims.entitlements.some((entitlement) => typeof entitlement !== "string")
  ) {
    problems.push("entitlements must be an array of strings");
  }
  if (!isValidKeyWrap(claims.keyWrap)) {
    problems.push("keyWrap must be empty or base64url (no padding) decoding to exactly 32 bytes");
  }
  return problems;
}
