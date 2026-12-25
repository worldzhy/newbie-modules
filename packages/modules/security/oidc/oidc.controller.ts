import { Controller, Get, Header, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiExcludeController } from "@nestjs/swagger";
import type { Response } from "express";
import { NoGuard } from "../authentication/public/public.decorator";
import { AccessTokenKeyConfig, AccessTokenKeyring } from "../token/access-token-keyring";

/** OIDC discovery document (RFC 8414 §3 / OpenID Connect Discovery §3). */
export interface OpenIdConfiguration {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  revocation_endpoint: string;
  jwks_uri: string;
  scopes_supported: string[];
  response_types_supported: string[];
  grant_types_supported: string[];
  subject_types_supported: string[];
  token_endpoint_auth_methods_supported: string[];
  revocation_endpoint_auth_methods_supported: string[];
  code_challenge_methods_supported: string[];
  id_token_signing_alg_values_supported: string[];
  claims_supported: string[];
}

/**
 * Public OIDC discovery surface (nightwatch-backend ADR-039).
 *
 * A relying party (ledger) must be able to find the signing keys and the
 * protocol endpoints without configuration: these two documents are the only
 * entry points it is given. Both are unauthenticated by definition — a client
 * fetches them before it holds any credential.
 *
 * Since phase 2 (ADR-039) the `openid` scope, the `id_token` (RS256) and the
 * `userinfo` endpoint are live, and discovery declares them as such.
 */
@ApiExcludeController()
@Controller(".well-known")
export class OidcController {
  private readonly issuer: string;
  private readonly keyring: AccessTokenKeyring;

  constructor(config: ConfigService) {
    const tokenConfig = config.getOrThrow<{ userAccess: AccessTokenKeyConfig }>("modules.security.token");
    this.keyring = AccessTokenKeyring.load(tokenConfig.userAccess);

    // The issuer is the public base URL of this API; every endpoint below is
    // derived from it, so a trailing slash would produce `//oauth/...`.
    const issuer = config.get<string>("modules.security.oidc.issuer")?.trim().replace(/\/+$/, "");
    if (!issuer) {
      throw new Error(
        "modules.security.oidc.issuer must be set to the public API base URL; refusing to serve discovery",
      );
    }
    this.issuer = issuer;
  }

  @NoGuard()
  @Get("openid-configuration")
  @Header("Cache-Control", "public, max-age=300")
  getConfiguration(@Res() response: Response): void {
    // The discovery document must be top-level JSON and never enter the business
    // {code,error,data} envelope.
    const configuration: OpenIdConfiguration = {
      issuer: this.issuer,
      authorization_endpoint: `${this.issuer}/oauth/authorize`,
      token_endpoint: `${this.issuer}/oauth/token`,
      userinfo_endpoint: `${this.issuer}/userinfo`,
      revocation_endpoint: `${this.issuer}/oauth/revoke`,
      jwks_uri: `${this.issuer}/.well-known/jwks.json`,
      scopes_supported: ["openid", "account.read"],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      subject_types_supported: ["public"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      id_token_signing_alg_values_supported: ["RS256"],
      claims_supported: ["sub", "iss", "aud", "exp", "iat", "nonce", "email", "email_verified", "name"],
    };
    response.json(configuration);
  }

  /**
   * Current signing key plus any retired key still inside its rotation window.
   * Both are public key material — the private key never leaves the process.
   */
  @NoGuard()
  @Get("jwks.json")
  @Header("Cache-Control", "public, max-age=300")
  getJwks(@Res() response: Response): void {
    response.json({ keys: this.keyring.jwks });
  }
}
