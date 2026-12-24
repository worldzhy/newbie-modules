import { Injectable, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import cryptoRandomString from "crypto-random-string";
import { decode, JwtPayload, sign, SignOptions, verify } from "jsonwebtoken";
import { v4 } from "uuid";
import { INVALID_TOKEN } from "@devbie/newbie/exceptions/errors.constants";
import { SECURITY_TOKEN_EXPIRES_IN } from "../security-config.constants";
import { AccessTokenKeyConfig, AccessTokenKeyring } from "./access-token-keyring";
import { TokenSubject } from "./token.constants";
import express from "express";

/** Shape of the `modules.security.token` configuration subtree. */
interface TokenModuleConfig {
  defaultSecret: string;
  userAccess: AccessTokenKeyConfig;
  userRefresh: { secret: string };
}

/** Public literal that must never be accepted as a signing key. */
const KNOWN_PUBLIC_SECRET = "your-default-token-secret";

/** Prefix for sealed tokens, so a future key/algorithm change can rotate. */
const SEALED_TOKEN_PREFIX = "v1";
const SEALED_TOKEN_IV_BYTES = 12;
const SEALED_TOKEN_TAG_BYTES = 16;

/**
 * Key domain strings for sealed values: one per kind of secret, so the derived
 * keys never overlap even though they share the same source secret.
 */
type SealedDomain = "refresh-token" | "totp-secret";

/**
 * A signing secret is only usable when it is long enough to be unguessable.
 * Failing here stops the process at startup instead of letting every token be
 * forgeable with a value that ships in the source tree.
 */
function assertUsableSecret(secret: unknown, key: string, minimumLength = 32): asserts secret is string {
  if (typeof secret !== "string" || secret.length < minimumLength || secret === KNOWN_PUBLIC_SECRET) {
    throw new Error(
      `${key} must be a non-public secret of at least ${minimumLength} characters; refusing to sign tokens`,
    );
  }
}

@Injectable()
export class TokenService {
  private tokenConfig: TokenModuleConfig;
  private accessTokenKeyring: AccessTokenKeyring;

  constructor(private config: ConfigService) {
    this.tokenConfig = this.config.getOrThrow("modules.security.token");
    assertUsableSecret(this.tokenConfig.defaultSecret, "modules.security.token.defaultSecret");
    // Asymmetric key material for access tokens: invalid or missing keys stop
    // the process here rather than letting every token be unverifiable later.
    this.accessTokenKeyring = AccessTokenKeyring.load(this.tokenConfig.userAccess);
  }

  /**
   * Sign a JWT
   */
  sign(params: { payload: number | string | object | Buffer; secret?: string | null; options: SignOptions }) {
    let { payload, secret } = params;
    const { options } = params;
    if (typeof payload === "number") payload = payload.toString();
    secret = secret ?? this.tokenConfig.defaultSecret;
    assertUsableSecret(secret, "token signing secret");
    return sign(payload, secret, options);
  }

  /**
   * Verify and decode a JWT
   */
  verify<T extends JwtPayload | string>(params: {
    token: string;
    secret?: string | null;
    options: { subject: string };
  }) {
    const { token, options } = params;
    let { secret } = params;
    secret = secret ?? this.tokenConfig.defaultSecret;
    // Verification also fails closed: a missing secret must not degrade into an
    // implicit "any token signed with the literal" acceptance path.
    assertUsableSecret(secret, "token verification secret");

    try {
      return verify(token, secret, options) as T;
    } catch {
      throw new UnauthorizedException(INVALID_TOKEN);
    }
  }

  /**
   * Generate a UUID
   */
  generateUuid() {
    return v4();
  }

  /**
   * Generate a cryptographically strong random string
   * @param length - Length of returned string
   * @param charactersOrType - Characters or one of the supported types
   */
  async generateRandomString(length = 32, charactersOrType = "alphanumeric"): Promise<string> {
    if (
      ["hex", "base64", "url-safe", "numeric", "distinguishable", "ascii-printable", "alphanumeric"].includes(
        charactersOrType,
      )
    )
      return cryptoRandomString({
        length,
        type: charactersOrType as
          "hex" | "base64" | "url-safe" | "numeric" | "distinguishable" | "ascii-printable" | "alphanumeric",
      });
    return cryptoRandomString({ length, characters: charactersOrType });
  }

  /**
   * Sign user access token. The payload carries the session id as the standard
   * `sid` claim, so authentication resolves the session by id instead of by the
   * token string (devbie ADR-051).
   *
   * Signed with RS256 and stamped with the key's `kid`: access tokens are the
   * one credential a third party verifies, and it does so against
   * `/.well-known/jwks.json` (nightwatch-backend ADR-039).
   */
  signUserAccessToken(payload: { userId: string; sessionId: number; audience: string }) {
    return sign({ userId: payload.userId, sid: payload.sessionId }, this.accessTokenKeyring.signingKeyPem, {
      algorithm: "RS256",
      keyid: this.accessTokenKeyring.kid,
      subject: TokenSubject.USER_ACCESS_TOKEN,
      audience: payload.audience,
      expiresIn: SECURITY_TOKEN_EXPIRES_IN.userAccess,
      // Unique per issuance so repeated signings in the same second still
      // produce distinct tokens, even though several of them now name the
      // same session through `sid`.
      jwtid: this.generateUuid(),
    });
  }

  /**
   * Sign an OIDC id_token (ADR-039 phase 2).
   *
   * Shares the same RS256 key (same `kid`) as access tokens; a relying party
   * verifies it through `/.well-known/jwks.json`. Claims follow OIDC Core:
   * `iss`/`sub`/`aud`/`exp`/`iat`, plus the `nonce` passed through at
   * authorization time. `sub` is the end-user id (not a TokenSubject
   * constant), which OIDC mandates.
   *
   * The issuer is not read in the constructor: SecurityModule's OidcController
   * already validated at startup that the config exists, so it is always
   * available at runtime; reading it lazily avoids adding an extra config
   * dependency to existing tests that do not involve OIDC.
   */
  signIdToken(payload: { userId: string; clientId: string; nonce?: string | null; expiresIn?: string | number }) {
    const issuer = this.config.get<string>("modules.security.oidc.issuer");
    if (!issuer) {
      throw new Error("modules.security.oidc.issuer is required to sign an OIDC id_token");
    }
    const claims: Record<string, unknown> = {
      iss: issuer,
      sub: payload.userId,
      aud: payload.clientId,
    };
    if (payload.nonce) claims.nonce = payload.nonce;
    // Note: SignOptions.subject is not used — it would override `sub` in the payload.
    // The id_token `sub` must be the end-user id (OIDC Core) and is already set in claims.
    // expiresIn is passed through as the StringValue/number union SignOptions accepts.
    const expiresIn = (payload.expiresIn ?? SECURITY_TOKEN_EXPIRES_IN.userAccess) as SignOptions["expiresIn"];
    return sign(claims, this.accessTokenKeyring.signingKeyPem, {
      algorithm: "RS256",
      keyid: this.accessTokenKeyring.kid,
      expiresIn,
      jwtid: this.generateUuid(),
    });
  }

  /**
   * Verify user access token
   * Returns an object with userId, the session id (`sid`), iat and exp.
   * `sid` is optional because tokens signed before devbie ADR-051 do not carry
   * it; callers must reject such tokens instead of querying with undefined.
   * If the token is invalid, it throws an UnauthorizedException
   */
  verifyUserAccessToken(token: string) {
    // The key is selected by the header `kid`, and only RS256 is accepted:
    // an HS256 token cannot be verified with a public key, and an unknown kid
    // fails closed rather than falling back to the current key.
    const header = decode(token, { complete: true })?.header as { kid?: unknown } | undefined;
    const kid = typeof header?.kid === "string" ? header.kid : undefined;
    const publicKeyPem = this.accessTokenKeyring.verificationKeyPem(kid);
    if (!publicKeyPem) {
      throw new UnauthorizedException(INVALID_TOKEN);
    }

    try {
      return verify(token, publicKeyPem, {
        algorithms: ["RS256"],
        subject: TokenSubject.USER_ACCESS_TOKEN,
      }) as { userId: string; sid?: number; aud: string; iat: number; exp: number };
    } catch {
      throw new UnauthorizedException(INVALID_TOKEN);
    }
  }

  /**
   * Sign user refresh token
   */
  signUserRefreshToken(payload: { userId: string }, options?: { expiresIn: SignOptions["expiresIn"] }) {
    return this.sign({
      payload,
      secret: this.tokenConfig.userRefresh.secret || this.tokenConfig.defaultSecret,
      options: {
        subject: TokenSubject.USER_REFRESH_TOKEN,
        expiresIn: options ? options.expiresIn : SECURITY_TOKEN_EXPIRES_IN.userRefresh,
        // Unique per issuance: within the same second, iat/exp would otherwise
        // be identical and rotation would store the same token string, which
        // makes reuse detection impossible.
        jwtid: this.generateUuid(),
      },
    });
  }

  /**
   * Verify user refresh token
   * Returns an object with userId, iat (issued at), and exp (expiration)
   * If the token is invalid, it throws an UnauthorizedException
   */
  verifyUserRefreshToken(token: string) {
    return this.verify<{ userId: string; iat: number; exp: number }>({
      token,
      secret: this.tokenConfig.userRefresh.secret || this.tokenConfig.defaultSecret,
      options: {
        subject: TokenSubject.USER_REFRESH_TOKEN,
      },
    });
  }

  /**
   * Deterministic SHA-256 hex digest of a token. Used to store refresh tokens
   * as hashes at rest (nightwatch-backend ADR-034): lookup and rotation match by hash, and a
   * database read never yields a usable credential.
   */
  hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  /**
   * Reversibly seal a credential that must remain usable for a short window
   * (the refresh-token idempotency replay). AES-256-GCM with a key derived
   * from the refresh-token signing secret and a distinct domain string, so a
   * database read yields ciphertext rather than a live token (R20-11).
   */
  sealToken(token: string): string {
    return this.seal(token, "refresh-token");
  }

  /**
   * Open a value produced by sealToken(). A malformed or tampered value is
   * rejected as an invalid token — never partially decoded.
   */
  openSealedToken(sealed: string): string {
    return this.openSealed(sealed, "refresh-token");
  }

  /**
   * Seal a TOTP shared secret before it is persisted (R33-04). The domain
   * string is distinct from the refresh-token one, so the two ciphertext
   * families are not interchangeable: a sealed refresh token can never be
   * opened as an authenticator secret, or the reverse.
   */
  sealTotpSecret(secret: string): string {
    return this.seal(secret, "totp-secret");
  }

  /**
   * Open a value produced by sealTotpSecret(). A damaged stored secret is a
   * credential failure, not a plaintext fallback: the caller must not proceed
   * with an unreadable authenticator secret.
   */
  openTotpSecret(sealed: string): string {
    return this.openSealed(sealed, "totp-secret");
  }

  private seal(value: string, domain: SealedDomain): string {
    const iv = randomBytes(SEALED_TOKEN_IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.sealedKey(domain), iv);
    const payload = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return [
      SEALED_TOKEN_PREFIX,
      iv.toString("base64url"),
      cipher.getAuthTag().toString("base64url"),
      payload.toString("base64url"),
    ].join(".");
  }

  private openSealed(sealed: string, domain: SealedDomain): string {
    const [version, iv, tag, payload] = sealed.split(".");
    if (version !== SEALED_TOKEN_PREFIX || !iv || !tag || !payload) {
      throw new UnauthorizedException(INVALID_TOKEN);
    }
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.sealedKey(domain), Buffer.from(iv, "base64url"));
      const tagBytes = Buffer.from(tag, "base64url");
      if (tagBytes.length !== SEALED_TOKEN_TAG_BYTES) {
        throw new Error("invalid tag length");
      }
      decipher.setAuthTag(tagBytes);
      return Buffer.concat([decipher.update(Buffer.from(payload, "base64url")), decipher.final()]).toString("utf8");
    } catch {
      throw new UnauthorizedException(INVALID_TOKEN);
    }
  }

  private sealedKey(domain: SealedDomain): Buffer {
    const secret = this.tokenConfig.userRefresh.secret || this.tokenConfig.defaultSecret;
    assertUsableSecret(secret, "sealing secret");
    return createHash("sha256").update(`${secret}:${domain}-next`).digest();
  }

  /**
   * Get token from HTTP request
   * @param request - Express request object
   * @returns The token if present, otherwise undefined
   */
  getTokenFromHttpRequest(request: express.Request): string | undefined {
    const [type, token] = request.headers.authorization?.split(" ") ?? [];
    return type === "Bearer" ? token : undefined;
  }
}
