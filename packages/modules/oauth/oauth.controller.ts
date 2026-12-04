import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Ip,
  Param,
  Post,
  Query,
  Req,
  Res,
  Headers,
} from "@nestjs/common";
import { Request } from "express";
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Response } from "express";
import { Prisma } from "@generated/prisma/client";
import { PermissionAction } from "@generated/prisma/client";
import { RequirePermission } from "@modules/security/authorization/require-permission.decorator";
import { AllowOAuth } from "@modules/security/authorization/scope.guard";
import { NoGuard } from "@modules/security/authentication/public/public.decorator";
import { UserRequest } from "@modules/security/security.interface";
import {
  CreateOAuthClientDto,
  OAuthTokenRequestDto,
  OAuthClientResponseDto,
  OAuthTokenResponseDto,
  RevokeOAuthTokenDto,
} from "./oauth.dto";
import { OAuthService } from "./oauth.service";

/**
 * Two endpoint families:
 *
 * 1. Public OAuth protocol endpoints — `/oauth/*`. The authorize flow requires
 *    an existing web session (the caller is a logged-in browser user granting a
 *    client), but token exchange and revocation are public / bearer respectively.
 * 2. Admin client management — `/iam/oauth-clients`, gated by the standard
 *    IAM permission check, same as roles/permissions.
 *
 * NOTE: authorize currently returns the issued code as JSON for machine
 * testing; the HTML consent page is a follow-up front-end concern. The
 * redirect semantics (302 back to redirect_uri?code&state) are preserved for
 * the consent-approval path.
 */
@ApiTags("Account / OAuth")
@Controller()
export class OAuthController {
  constructor(private readonly oauthService: OAuthService) {}

  // ---------------------------------------------------------------------------
  // Admin client management (IAM)
  // ---------------------------------------------------------------------------

  @ApiBearerAuth()
  @RequirePermission(PermissionAction.List, Prisma.ModelName.OAuthClient)
  @Get("iam/oauth-clients")
  @ApiOperation({ summary: "List registered OAuth clients (admin)" })
  @ApiResponse({ type: OAuthClientResponseDto, isArray: true })
  async listClients(): Promise<OAuthClientResponseDto[]> {
    return (await this.oauthService.listClients()) as OAuthClientResponseDto[];
  }

  @ApiBearerAuth()
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.OAuthClient)
  @Post("iam/oauth-clients")
  @ApiOperation({ summary: "Register an OAuth client (admin)" })
  @ApiResponse({ type: OAuthClientResponseDto })
  async createClient(
    @Req() req: UserRequest,
    @Body() data: CreateOAuthClientDto,
    @Ip() ipAddress: string,
    @Headers("user-agent") userAgent: string,
  ): Promise<OAuthClientResponseDto & { clientSecret?: string }> {
    return (await this.oauthService.createClient({
      actorId: req.user.userId,
      ipAddress,
      userAgent,
      data,
    })) as OAuthClientResponseDto & { clientSecret?: string };
  }

  @ApiBearerAuth()
  @RequirePermission(PermissionAction.Delete, Prisma.ModelName.OAuthClient)
  @Delete("iam/oauth-clients/:clientId")
  @ApiOperation({ summary: "Revoke an OAuth client (admin)" })
  @ApiResponse({ type: OAuthClientResponseDto })
  async revokeClient(
    @Req() req: UserRequest,
    @Param("clientId") clientId: string,
    @Ip() ipAddress: string,
    @Headers("user-agent") userAgent: string,
  ): Promise<OAuthClientResponseDto> {
    return (await this.oauthService.revokeClient({
      clientId,
      actorId: req.user.userId,
      ipAddress,
      userAgent,
    })) as OAuthClientResponseDto;
  }

  // ---------------------------------------------------------------------------
  // Public protocol endpoints
  // ---------------------------------------------------------------------------

  /**
   * Authorize entry point. The default session guard requires an authenticated
   * web session here (the browser user is granting a client). If a standing
   * consent already covers the scope, the controller 302-redirects immediately;
   * otherwise it returns the challenge so the front-end can render the consent
   * page.
   */
  @NoGuard()
  @ApiBearerAuth()
  @Get("oauth/authorize")
  @ApiOperation({ summary: "Start the OAuth authorize flow" })
  @ApiResponse({
    status: 302,
    description: "Redirect back to the client with code & state, or to the consent page, or to the login page",
  })
  async authorize(
    @Req() req: Request,
    @Res() res: Response,
    @Query("client_id") clientId: string,
    @Query("redirect_uri") redirectUri: string,
    @Query("scope") scope: string,
    @Query("code_challenge") codeChallenge: string,
    @Query("code_challenge_method") codeChallengeMethod: string,
    @Query("state") state: string,
    @Query("nonce") nonce?: string,
  ) {
    // NoGuard() lets unlogged browsers reach this handler. We manually
    // extract the access token from the Authorization header or the
    // access_token cookie (set at login) and resolve the session. If both are
    // absent / invalid, 302 to the front-end login page carrying the original
    // authorize URL so the browser returns here after signing in.
    const user = await this.oauthService.resolveUserFromRequest(req);
    if (!user) {
      const frontendUrl = process.env.APP_FRONTEND_URL ?? "http://localhost:3001";
      const originalUrl = `${req.originalUrl.startsWith("/") ? "" : "/"}${req.originalUrl}`;
      // The nw-frontend login page reads `redirectUrl` (not `redirect`) and
      // validates it as a same-origin relative path before router.push().
      //
      // The post-login bounce must re-enter *this* backend origin through the
      // frontend dev proxy (`/api/oauth/authorize?...`): the access_token
      // cookie is scoped to the browser's login origin. In local dev the
      // user logs in on http://localhost:3001 (same-origin /api calls), so a
      // bounce to http://localhost:3000/oauth/authorize would never carry
      // the cookie and would redirect to the login page in a loop. Proxying
      // the authorize endpoint keeps the whole OAuth handshake on the login
      // origin; in production the edge proxy owns /api identically.
      const proxyUrl = `/api${originalUrl}`;
      const loginUrl = `${frontendUrl}/account/login?redirectUrl=${encodeURIComponent(proxyUrl)}`;
      return res.redirect(302, loginUrl);
    }

    const result = await this.oauthService.authorize({
      userId: user.userId,
      clientId,
      redirectUri,
      scope,
      codeChallenge,
      codeChallengeMethod,
      state,
      nonce,
    });

    if (!result.requireConsent) {
      const separator = result.redirectUri.includes("?") ? "&" : "?";
      return res.redirect(
        302,
        `${result.redirectUri}${separator}code=${encodeURIComponent(result.code)}&state=${encodeURIComponent(result.state)}`,
      );
    }
    // Redirect to the front-end consent page with the challenge params.
    const frontendUrl = process.env.APP_FRONTEND_URL ?? "http://localhost:3001";
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope,
      code_challenge: codeChallenge ?? "",
      code_challenge_method: codeChallengeMethod ?? "",
      state: state ?? "",
      // OIDC nonce 透传给 consent 页，由其在 approveConsent 时回传（ADR-039 阶段 2）。
      nonce: nonce ?? "",
    });
    return res.redirect(302, `${frontendUrl}/oauth/consent?${params.toString()}`);
  }

  /**
   * Consent approval (called by the front-end consent page for the logged-in
   * user). Issues the code and 302-redirects back to the client.
   */
  @ApiBearerAuth()
  @Post("oauth/authorize/consent")
  @ApiOperation({ summary: "Approve the consent page and issue an authorization code" })
  @ApiResponse({ status: 302, description: "Redirect back to the client with code & state" })
  async approveConsent(
    @Req() req: UserRequest,
    @Res() res: Response,
    @Body()
    body: {
      clientId: string;
      scope: string;
      redirectUri: string;
      codeChallenge: string;
      state: string;
      // OIDC nonce 由 consent 页回传（ADR-039 阶段 2）。
      nonce?: string;
    },
  ) {
    const result = await this.oauthService.approveConsent({
      userId: req.user.userId,
      ...body,
    });
    const separator = result.redirectUri.includes("?") ? "&" : "?";
    return res.redirect(
      302,
      `${result.redirectUri}${separator}code=${encodeURIComponent(result.code)}&state=${encodeURIComponent(result.state)}`,
    );
  }

  /**
   * Public token endpoint (RFC 6749 §4.1.3). No guard: the one-time code +
   * PKCE verifier authenticate the caller.
   */
  @NoGuard()
  @Post("oauth/token")
  @ApiOperation({ summary: "Token endpoint: authorization_code exchange or refresh_token rotation" })
  @ApiResponse({ type: OAuthTokenResponseDto })
  async exchangeCode(
    @Body() body: OAuthTokenRequestDto,
    @Ip() ipAddress: string,
    @Headers("user-agent") userAgent: string,
  ): Promise<OAuthTokenResponseDto> {
    if (body.grantType === "authorization_code") {
      const { code, redirectUri, codeVerifier, clientId } = body;
      if (!code || !redirectUri || !codeVerifier) {
        throw new BadRequestException({
          error: "invalid_request",
          error_description: "code, redirectUri and codeVerifier are required for authorization_code",
        });
      }
      const result = await this.oauthService.exchangeCodeForToken({
        code,
        redirectUri,
        clientId,
        codeVerifier,
        ipAddress,
        userAgent,
      });
      return { tokenType: "Bearer", ...result };
    }
    if (body.grantType === "refresh_token") {
      const result = await this.oauthService.refreshTokenGrant({
        refreshToken: body.refreshToken ?? "",
        clientId: body.clientId,
        ipAddress,
        userAgent,
      });
      return { tokenType: "Bearer", ...result };
    }
    throw new BadRequestException({
      error: "unsupported_grant_type",
      error_description: 'supported grant types: "authorization_code", "refresh_token"',
    });
  }

  /** RFC 7009 revoke. The bearer access token authenticates the caller. */
  @AllowOAuth()
  @ApiBearerAuth()
  @Post("oauth/revoke")
  @ApiOperation({ summary: "Revoke a refresh token" })
  @ApiResponse({ status: 200, description: "Token revoked (or already unknown); always succeeds per RFC 7009" })
  async revoke(
    @Req() req: UserRequest,
    @Body() body: RevokeOAuthTokenDto,
    @Ip() ipAddress: string,
    @Headers("user-agent") userAgent: string,
  ) {
    return await this.oauthService.revokeToken({
      refreshToken: body.token,
      actorId: req.user.userId,
      ipAddress,
      userAgent,
    });
  }
}
