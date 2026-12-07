import { Controller, ForbiddenException, Get, Req, Res, UnauthorizedException } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { UserRequest } from "../security.interface";
import { AllowOAuth } from "../authorization/scope.guard";

/**
 * OIDC UserInfo 端点（nightwatch-backend ADR-039 阶段 2）。
 *
 * 用 Bearer access token 鉴权：令牌对应的 session 必须携带 openid scope，
 * 否则返回 403 insufficient_scope。Web 会话（oauthScope 为空）视为终端用户
 * 自取自身信息，允许通过。仅返回非空的标准 claims（sub 必填）。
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
    // OAuth 会话受 openid scope 约束；普通 Web 会话（oauthScope 为空）放行。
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
      // 令牌仍有效但用户已不存在，按未认证处理。
      throw new UnauthorizedException({ error: "invalid_token", error_description: "user not found" });
    }

    // UserInfo 同样必须返回标准顶层 claims，不能套业务响应信封。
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
