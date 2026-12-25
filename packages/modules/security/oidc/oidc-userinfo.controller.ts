import { Controller, ForbiddenException, Get, Req, Res, UnauthorizedException } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { UserRequest } from "../security.interface";
import { AllowOAuth } from "../authorization/scope.guard";

/**
 * OIDC UserInfo endpoint (nightwatch-backend ADR-039 phase 2).
 *
 * Authenticated with a Bearer access token: the token's session must carry the
 * openid scope, otherwise 403 insufficient_scope. Web sessions (empty
 * oauthScope) count as an end user reading their own information and pass.
 * Only non-empty standard claims are returned (sub is mandatory).
 */
@ApiTags("OIDC")
@Controller()
export class OidcUserinfoController {
  constructor(private readonly prisma: PrismaService) {}

  @Get("userinfo")
  @AllowOAuth()
  @ApiBearerAuth()
  @ApiOperation({ summary: "OIDC UserInfo: return the authenticated end-user's claims" })
  @ApiResponse({ status: 200, description: "OIDC UserInfo claims: sub, and optionally email/name" })
  async userinfo(@Req() request: UserRequest, @Res() response: Response): Promise<void> {
    // OAuth sessions are bound to the openid scope; plain Web sessions (empty oauthScope) pass.
    const oauthScope = request.user.oauthScope;
    if (oauthScope && !oauthScope.split(/\s+/).filter(Boolean).includes("openid")) {
      throw new ForbiddenException({
        error: "insufficient_scope",
        error_description: "the access token does not carry the openid scope",
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: request.user.userId },
      select: { id: true, email: true, name: true, emails: { select: { email: true, isVerified: true } } },
    });
    if (!user) {
      // The token is still valid but the user is gone: treat it as unauthenticated.
      throw new UnauthorizedException({ error: "invalid_token", error_description: "user not found" });
    }

    // UserInfo must likewise return the standard top-level claims, never the business
    // response envelope.
    response.json({
      sub: user.id,
      ...(user.email
        ? {
            email: user.email,
            email_verified: user.emails.some((email) => email.email === user.email && email.isVerified),
          }
        : {}),
      ...(user.name ? { name: user.name } : {}),
    });
  }
}
