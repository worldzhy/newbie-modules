import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ArrayMaxSize, ArrayUnique, IsArray, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

import { IsOAuthRedirectUri } from "./is-oauth-redirect-uri.validator";

/**
 * Client registration is admin-only and irreversible in the credential sense:
 * the plaintext secret is returned exactly once on creation. A public client
 * (e.g. a desktop app) omits the secret and authenticates solely through PKCE.
 */
export class CreateOAuthClientDto {
  @ApiProperty({
    type: String,
    example: "client-app",
    description: "Stable, human-readable client id handed to third parties",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  clientId!: string;

  @ApiProperty({
    type: String,
    isArray: true,
    example: ["ledger://oauth/callback", "https://app.example.com/callback"],
    description:
      "Allowed redirect URIs. Accepts https:// web URLs, http://localhost/ or http://127.0.0.1/ dev URLs, and native app schemes like ledger://oauth/callback. authorize rejects anything not exactly matching one entry.",
  })
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(10)
  @IsOAuthRedirectUri({ each: true })
  @IsNotEmpty()
  redirectUris!: string[];

  @ApiProperty({
    type: String,
    isArray: true,
    example: ["identity"],
    description: "Scope whitelist this client may request; authorize intersects the requested scope",
  })
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @IsNotEmpty()
  scopes!: string[];

  @ApiPropertyOptional({ type: String, example: "Client desktop app" })
  @IsString()
  @MaxLength(256)
  @IsOptional()
  description?: string;
}

export class OAuthClientResponseDto {
  @ApiProperty({ type: Number })
  id!: number;

  @ApiProperty({ type: String })
  clientId!: string;

  @ApiProperty({ type: String, isArray: true })
  redirectUris!: string[];

  @ApiProperty({ type: String, isArray: true })
  scopes!: string[];

  @ApiPropertyOptional({ type: String, nullable: true })
  description?: string | null;

  @ApiPropertyOptional({ type: Date, nullable: true })
  revokedAt?: Date | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: String })
  createdBy!: string;

  /**
   * Plaintext client secret, returned exactly once at creation. It is never
   * stored in plaintext and never returned again; the admin must copy it
   * immediately. Absent on list and revoke responses.
   */
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "Plaintext secret, returned only at creation time",
  })
  clientSecret?: string | null;
}

/**
 * Token-endpoint request (RFC 6749 §4.1.3 authorization_code + §6
 * refresh_token). The token endpoint is public: the authorization_code grant
 * authenticates the caller with a one-time code + PKCE verifier, the
 * refresh_token grant with the refresh token itself, so no guard decorator is
 * attached. Grant-specific required fields are enforced per branch in the
 * controller/service, since they differ by `grantType`.
 */
export class OAuthTokenRequestDto {
  @ApiProperty({ type: String, example: "authorization_code", description: "authorization_code | refresh_token" })
  @IsString()
  @IsNotEmpty()
  grantType!: string;

  @ApiProperty({ type: String })
  @IsString()
  @IsNotEmpty()
  clientId!: string;

  // --- authorization_code grant fields ---
  @ApiPropertyOptional({ type: String, description: "The code received at the end of the authorize flow" })
  @IsString()
  @IsOptional()
  code?: string;

  @ApiPropertyOptional({ type: String, description: "Must be identical to the redirect_uri used at authorize time" })
  @IsString()
  @IsOptional()
  redirectUri?: string;

  @ApiPropertyOptional({
    type: String,
    description: "PKCE verifier; S256(code_verifier) must equal the stored challenge",
  })
  @IsString()
  @IsOptional()
  codeVerifier?: string;

  // --- refresh_token grant field ---
  @ApiPropertyOptional({ type: String, description: "Refresh token to rotate (refresh_token grant)" })
  @IsString()
  @IsOptional()
  refreshToken?: string;
}

/** RFC 6749 §5.1 token response. */
export class OAuthTokenResponseDto {
  @ApiProperty({ type: String })
  accessToken!: string;

  @ApiProperty({ type: String })
  refreshToken!: string;

  @ApiProperty({ type: String, example: "Bearer" })
  tokenType!: string;

  @ApiProperty({ type: Number, example: 600 })
  expiresIn!: number;

  @ApiProperty({ type: String })
  scope!: string;

  // OIDC id_token（ADR-039 阶段 2）：仅当授予 scope 含 openid 时出现在响应中。
  // 框架会把控制器返回包进 { data } 信封并保持 camelCase，即 data.idToken。
  @ApiPropertyOptional({
    type: String,
    description: "OIDC id_token (JWT, RS256); present only when the granted scope includes openid",
  })
  idToken?: string;
}

/** RFC 7009 revoke request. The body token is the refresh token to invalidate. */
export class RevokeOAuthTokenDto {
  @ApiProperty({ type: String })
  @IsString()
  @IsNotEmpty()
  token!: string;

  @ApiPropertyOptional({ type: String, example: "refresh_token" })
  @IsString()
  @IsOptional()
  tokenTypeHint?: string;
}
