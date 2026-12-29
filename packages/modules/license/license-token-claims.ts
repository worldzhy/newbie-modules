import { LICENSE_TOKEN_FORMATS, type LicenseTokenFormatValue } from "./license.constants";

/**
 * Token payload contract shared by every codec (ADR-103 D3). Times are epoch
 * seconds so the payload stays a plain JSON document; `keyWrap` is an opaque
 * claim the module stores and hands out verbatim.
 */
export interface LicenseTokenClaims {
  schemaVersion: number;
  licenseId: string;
  seatId: string;
  fingerprint: string;
  issuedAt: number;
  expiresAt: number;
  tokenTtlHours: number;
  minAppVersion: string;
  entitlements: string[];
  keyWrap: string;
}

/** The payload schema version understood by the `ED25519_JSON_V1` codec. */
export const LICENSE_TOKEN_SCHEMA_VERSION = 1;

/** The first token format; named in ADR-103 D3 and stored on the product row. */
export const DEFAULT_LICENSE_TOKEN_FORMAT: LicenseTokenFormatValue = LICENSE_TOKEN_FORMATS[0];

export interface LicenseTokenCodec {
  readonly format: LicenseTokenFormatValue;
  /** Sign `claims` with a PKCS#8 DER Ed25519 private key and return the wire token. */
  sign(claims: LicenseTokenClaims, privateKeyDer: Buffer): string;
}

export interface LicenseTokenSource {
  license: {
    licenseId: string;
    expiresAt: Date;
    tokenTtlHours: number;
    minAppVersion: string;
    entitlements: string[];
  };
  seat: {
    seatId: string;
    fingerprint: string;
  };
  keyWrap: string;
  issuedAtSeconds: number;
}

/** Build the claim set a token for `seat` carries; no field is left to a default. */
export function buildLicenseTokenClaims(source: LicenseTokenSource): LicenseTokenClaims {
  return {
    schemaVersion: LICENSE_TOKEN_SCHEMA_VERSION,
    licenseId: source.license.licenseId,
    seatId: source.seat.seatId,
    fingerprint: source.seat.fingerprint,
    issuedAt: source.issuedAtSeconds,
    expiresAt: Math.floor(source.license.expiresAt.getTime() / 1000),
    tokenTtlHours: source.license.tokenTtlHours,
    minAppVersion: source.license.minAppVersion,
    entitlements: [...source.license.entitlements],
    keyWrap: source.keyWrap,
  };
}
