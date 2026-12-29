import { Ed25519JsonTokenCodec } from "./license-ed25519-json-token-codec";
import type { LicenseTokenCodec } from "./license-token-claims";
import type { LicenseTokenFormatValue } from "./license.constants";

/** Codec registry keyed by `LicenseProduct.tokenFormat`. */
const TOKEN_CODECS: Record<LicenseTokenFormatValue, LicenseTokenCodec> = {
  ED25519_JSON_V1: new Ed25519JsonTokenCodec(),
};

export class UnsupportedLicenseTokenFormatError extends Error {}

/** Resolve the codec a product's `tokenFormat` selects; unknown formats fail closed. */
export function resolveLicenseTokenCodec(format: string): LicenseTokenCodec {
  const codec = (TOKEN_CODECS as Record<string, LicenseTokenCodec | undefined>)[format];
  if (!codec) {
    throw new UnsupportedLicenseTokenFormatError(`Unsupported license token format '${format}'.`);
  }
  return codec;
}
