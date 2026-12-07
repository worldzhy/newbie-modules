import { BadRequestException, Controller, Get, Ip, Query, Req, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiFoundResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import { randomUUID } from "crypto";
import { Request, Response } from "express";
import { NoGuard } from "@modules/security/authentication/public/public.decorator";
import { CookieName, CookieService } from "@modules/security/cookie/cookie.service";
import { isSafeRedirectPath } from "@modules/security/cookie/redirect-path";
import { PendingApprovalException } from "@modules/account/auth/auth.service";
import { isInactiveAccountError } from "@modules/account/auth/inactive-account";
import { LoginResult } from "@modules/account/account.interface";
import {
  NightwatchAuthService,
  parseNightwatchOAuthTransaction,
} from "@modules/account/auth/nightwatch/nightwatch-auth.service";

/** Browser login through Nightwatch OAuth/OIDC Authorization Code + PKCE. */
@ApiTags("Account / Auth")
@Controller("auth")
export class LoginByNightwatchController {
  constructor(
    private readonly nightwatchAuthService: NightwatchAuthService,
    private readonly config: ConfigService,
    private readonly cookieService: CookieService,
  ) {}

  @ApiFoundResponse({ description: "Redirect to the Nightwatch authorization page." })
  @NoGuard()
  @Get("login-by-nightwatch")
  @ApiOperation({ summary: "Initiate Nightwatch OAuth login" })
  async signinWithNightwatch(@Req() request: Request, @Res() response: Response): Promise<void> {
    const { authorizeUrl, transaction } = await this.nightwatchAuthService.createAuthorizationRequest();
    const transactionCookie = this.cookieService.generateForOAuthTransaction(JSON.stringify(transaction));
    response.cookie(transactionCookie.name, transactionCookie.value, transactionCookie.options);

    const redirectUrl = request.query.redirectUrl;
    if (isSafeRedirectPath(redirectUrl)) {
      const redirectCookie = this.cookieService.generateForOAuthRedirect(redirectUrl);
      response.cookie(redirectCookie.name, redirectCookie.value, redirectCookie.options);
    } else {
      this.cookieService.clearOAuthCookie(CookieName.OAUTH_REDIRECT_URL, response);
    }

    response.redirect(authorizeUrl);
  }

  @ApiFoundResponse({ description: "Redirect to the frontend with a session or MFA challenge in the URL hash." })
  @NoGuard()
  @Get("login-by-nightwatch/redirect")
  @ApiOperation({ summary: "Nightwatch OAuth redirect callback" })
  async nightwatchOAuthRedirect(
    @Req() request: Request,
    @Res() response: Response,
    @Ip() ipAddress: string,
    @Query("code") code?: string,
    @Query("state") queryState?: string,
    @Query("error") error?: string,
  ): Promise<void> {
    const transaction = parseNightwatchOAuthTransaction(request.cookies?.[CookieName.NIGHTWATCH_OAUTH_TRANSACTION]);

    if (error) {
      throw new BadRequestException(`Nightwatch authorization denied: ${error}`);
    }
    if (!code || !queryState || !transaction || queryState !== transaction.state) {
      throw new BadRequestException("Nightwatch OAuth state verification failed.");
    }

    this.cookieService.clearOAuthCookie(CookieName.NIGHTWATCH_OAUTH_TRANSACTION, response);
    const identity = await this.nightwatchAuthService.exchangeCodeForIdentity(code, transaction);
    if (!identity) {
      throw new BadRequestException("Failed to verify the Nightwatch identity. Please try again.");
    }

    const frontendUrl = this.config.getOrThrow<string>("framework.app.frontendUrl");
    let loginResult: LoginResult;
    try {
      loginResult = await this.nightwatchAuthService.loginByNightwatch({
        ...identity,
        ipAddress,
        userAgent: request.headers["user-agent"] ?? "",
        response,
      });
    } catch (error) {
      if (error instanceof PendingApprovalException) {
        response.redirect(`${frontendUrl}/account/login?pendingApproval=1`);
        return;
      }
      if (isInactiveAccountError(error)) {
        response.redirect(`${frontendUrl}/account/login?inactive=1`);
        return;
      }
      throw error;
    }

    const proof = randomUUID();
    const proofCookie = this.cookieService.generateForOAuthCallbackProof(proof);
    response.cookie(proofCookie.name, proofCookie.value, proofCookie.options);

    const redirectUrl = request.cookies?.[CookieName.OAUTH_REDIRECT_URL];
    this.cookieService.clearOAuthCookie(CookieName.OAUTH_REDIRECT_URL, response);

    if ("totpToken" in loginResult) {
      const params = new URLSearchParams({ totpToken: loginResult.totpToken, proof });
      if (isSafeRedirectPath(redirectUrl)) params.set("redirectUrl", redirectUrl);
      response.redirect(`${frontendUrl}/account/login/totp-callback#${params.toString()}`);
      return;
    }

    const params = new URLSearchParams({
      token: loginResult.token,
      expiresIn: String(loginResult.tokenExpiresInSeconds),
      proof,
    });
    if (isSafeRedirectPath(redirectUrl)) params.set("redirectUrl", redirectUrl);
    response.redirect(`${frontendUrl}/account/login/nightwatch-callback#${params.toString()}`);
  }
}
