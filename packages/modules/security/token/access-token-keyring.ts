import { createPrivateKey, createPublicKey, KeyObject } from "crypto";

/**
 * Access-token signing keys (nightwatch-backend ADR-039 / ledger ADR-039).
 *
 * Access tokens are signed with RS256 so a relying party can verify them from
 * `/.well-known/jwks.json` without ever holding the signing secret. Refresh
 * tokens and the other short-lived links stay on the symmetric secrets: only
 * this token family is verified outside this process.
 *
 * The public key is derived from the private key instead of being configured
 * separately, so a half-rotated deployment (new private key, stale public key)
 * cannot silently publish a JWKS that fails to verify freshly signed tokens.
 */

/** Shape of the `userAccess` subtree in `modules.security.token`. */
export interface AccessTokenKeyConfig {
  privateKey?: string | null;
  kid?: string | null;
  /** JSON array of `{ kid, publicKey }` kept for verification during rotation. */
  retiredPublicKeys?: string | null;
}

/** A public key as published by the JWKS endpoint (RFC 7517). */
export interface AccessTokenJwk {
  kty: "RSA";
  kid: string;
  use: "sig";
  alg: "RS256";
  n: string;
  e: string;
}

/**
 * PEM values usually arrive through a single-line environment variable, where
 * newlines are stored as the literal two characters `\n`. Restore them; a
 * value that already contains real newlines is left untouched.
 */
function restorePem(value: string): string {
  return value.includes("\\n") ? value.replace(/\\n/g, "\n") : value;
}

function requireRsaKey(key: KeyObject, source: string, kind: "private" | "public"): void {
  if (key.asymmetricKeyType !== "rsa") {
    throw new Error(`${source} must be an RSA ${kind} key; refusing to sign or verify access tokens`);
  }
}

function toJwk(kid: string, publicKey: KeyObject): AccessTokenJwk {
  const { n, e } = publicKey.export({ format: "jwk" }) as { n?: string; e?: string };
  if (!n || !e) {
    throw new Error(`could not export the RSA public key for kid "${kid}" as a JWK`);
  }
  return { kty: "RSA", kid, use: "sig", alg: "RS256", n, e };
}

function parseRetiredPublicKeys(
  raw: string | null | undefined,
): { kid: string; publicKey: string; keyObject: KeyObject }[] {
  const value = raw?.trim();
  if (!value) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(
      "modules.security.token.userAccess.retiredPublicKeys must be a JSON array of { kid, publicKey } objects",
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(
      "modules.security.token.userAccess.retiredPublicKeys must be a JSON array of { kid, publicKey } objects",
    );
  }

  return parsed.map((entry) => {
    const { kid, publicKey } = (entry ?? {}) as { kid?: unknown; publicKey?: unknown };
    if (typeof kid !== "string" || !kid.trim() || typeof publicKey !== "string" || !publicKey.trim()) {
      throw new Error(
        "modules.security.token.userAccess.retiredPublicKeys must be a JSON array of { kid, publicKey } objects",
      );
    }
    const pem = restorePem(publicKey.trim());
    let keyObject: KeyObject;
    try {
      keyObject = createPublicKey(pem);
    } catch {
      throw new Error(`retired access-token public key "${kid}" is not a PEM-encoded public key`);
    }
    requireRsaKey(keyObject, `retired access-token public key "${kid}"`, "public");
    return { kid: kid.trim(), publicKey: pem, keyObject };
  });
}

export class AccessTokenKeyring {
  private constructor(
    /** `kid` of the key currently used for signing. */
    readonly kid: string,
    /** PKCS#8 / PEM private key handed to `jsonwebtoken`. */
    readonly signingKeyPem: string,
    private readonly verificationKeys: ReadonlyMap<string, string>,
    readonly jwks: readonly AccessTokenJwk[],
  ) {}

  /**
   * Load and validate the key material once, at construction time. Every
   * failure here is a startup failure: signing access tokens with a missing or
   * unusable key must never degrade into an implicit acceptance path.
   */
  static load(config: AccessTokenKeyConfig | null | undefined): AccessTokenKeyring {
    const kid = config?.kid?.trim();
    if (!kid) {
      throw new Error("modules.security.token.userAccess.kid must be set; refusing to sign access tokens");
    }

    const rawPrivateKey = config?.privateKey?.trim();
    if (!rawPrivateKey) {
      throw new Error("modules.security.token.userAccess.privateKey must be set; refusing to sign access tokens");
    }

    const signingKeyPem = restorePem(rawPrivateKey);
    let signingKey: KeyObject;
    try {
      signingKey = createPrivateKey(signingKeyPem);
    } catch {
      throw new Error("modules.security.token.userAccess.privateKey must be a PEM-encoded RSA private key");
    }
    requireRsaKey(signingKey, "modules.security.token.userAccess.privateKey", "private");

    const verificationKeys = new Map<string, string>();
    const jwks: AccessTokenJwk[] = [];
    const currentPublicKey = createPublicKey(signingKey);
    verificationKeys.set(kid, currentPublicKey.export({ type: "spki", format: "pem" }).toString());
    jwks.push(toJwk(kid, currentPublicKey));

    // Retired keys stay published (and accepted) for one rotation window, so
    // tokens signed before the switch keep verifying until they expire.
    for (const retired of parseRetiredPublicKeys(config?.retiredPublicKeys)) {
      if (verificationKeys.has(retired.kid)) {
        throw new Error(`duplicate access-token kid "${retired.kid}" in retiredPublicKeys`);
      }
      verificationKeys.set(retired.kid, retired.publicKey);
      jwks.push(toJwk(retired.kid, retired.keyObject));
    }

    return new AccessTokenKeyring(kid, signingKeyPem, verificationKeys, jwks);
  }

  /**
   * Public key (PEM) for a token header's `kid`. An unknown or absent `kid`
   * returns undefined so the caller fails closed instead of verifying against
   * an arbitrary key.
   */
  verificationKeyPem(kid: string | undefined): string | undefined {
    return kid ? this.verificationKeys.get(kid) : undefined;
  }
}
