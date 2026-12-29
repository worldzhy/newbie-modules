/**
 * Wire formats this module can sign. The enum value is stored on
 * `LicenseProduct.tokenFormat` and selects the codec; adding a format means
 * adding an enum value plus a codec implementation, never changing an
 * existing codec's semantics.
 */
export const LICENSE_TOKEN_FORMATS = ["ED25519_JSON_V1"] as const;
export type LicenseTokenFormatValue = (typeof LICENSE_TOKEN_FORMATS)[number];

/** The first token format; named in ADR-103 D3 and stored on the product row. */
export const DEFAULT_LICENSE_TOKEN_FORMAT: LicenseTokenFormatValue = LICENSE_TOKEN_FORMATS[0];

/** Module configuration path generated from `requires.config` (ADR-033). */
export const LICENSE_SIGNING_KEY_ENCRYPTION_CONFIG_PATH = "modules.license.signingKeyEncryptionKey";

/** Environment variable holding the base64-encoded 32-byte master key. */
export const LICENSE_SIGNING_KEY_ENCRYPTION_ENV = "LICENSE_SIGNING_KEY_ENCRYPTION_KEY";

/** Product key shape: lowercase words separated by single hyphens. */
export const LICENSE_PRODUCT_KEY_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const LICENSE_PRODUCT_KEY_MAX_LENGTH = 64;

/** `minAppVersion` accepts dotted numeric versions only (e.g. `0.1.0`). */
export const LICENSE_MIN_APP_VERSION_PATTERN = /^\d+(\.\d+)*$/;

export const LICENSE_TOKEN_TTL_HOURS_MAX = 8760;

/** Derived license status filter values (`GET /licenses?status=...`). */
export const LICENSE_STATUSES = ["active", "expired", "revoked"] as const;
export type LicenseStatusValue = (typeof LICENSE_STATUSES)[number];

/** Self-service plan terms; each maps to calendar months added to the license expiry. */
export const LICENSE_TERMS = ["month", "quarter", "year"] as const;
export type LicenseTermValue = (typeof LICENSE_TERMS)[number];

export const LICENSE_TERM_MONTHS: Record<LicenseTermValue, number> = {
  month: 1,
  quarter: 3,
  year: 12,
};

/**
 * License settings applied when self-service provisioning creates a fresh
 * license. A provisioned license can still be tuned through the admin API.
 */
export const LICENSE_SELF_PROVISION_DEFAULTS = {
  tokenTtlHours: 72,
  minAppVersion: "0.1.0",
  maxDevices: 1,
  entitlements: [] as string[],
};

/**
 * Audit events emitted by this module (`license.*`). The action column always
 * uses a finite `AuditAction` verb; rows carry only ids and the operator, never
 * token strings, wrapped keys or private key material.
 */
export const LicenseAuditEvent = {
  PRODUCT_CREATED: "license.product_created",
  PRODUCT_UPDATED: "license.product_updated",
  LICENSE_CREATED: "license.created",
  LICENSE_UPDATED: "license.updated",
  LICENSE_REVOKED: "license.revoked",
  DEVICE_BOUND: "license.device_bound",
  DEVICE_REVOKED: "license.device_revoked",
  TOKEN_ISSUED: "license.issued",
  TOKEN_REFRESHED: "license.refreshed",
  SIGNING_KEY_CREATED: "license.signing_key_created",
} as const;
