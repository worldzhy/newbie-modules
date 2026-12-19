import { Controller, Get, Post, Body, Query, UseGuards, HttpCode, HttpStatus } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import { ApiTags, ApiOperation, ApiBearerAuth, ApiResponse } from "@nestjs/swagger";
import { PermissionAction } from "@generated/prisma/client";
import { RequirePermission } from "@modules/security/authorization/require-permission.decorator";
import { LarkService } from "./lark.service";
import { LarkChatHistoryDto, LarkSendTextDto, LarkWebhookDto } from "./lark.dto";
import { NoGuard } from "@modules/security/authentication/public/public.decorator";

/**
 * Outbound admin surface.
 *
 * Authorization is platform-scoped, not per app: the caller holds
 * `LarkMessage:List` / `LarkMessage:Create` and may name any app registered in
 * this deployment. There is deliberately no per-account grant — chat accounts
 * are platform-level, and the platform's role model gives its operator role the
 * whole platform surface (ADR-043), so a narrower grant would claim a boundary
 * the host does not model. What *is* enforced: `appId` must name a registered
 * app (unknown ids answer 404 through `LarkService.getClient`), and history
 * reads are limited to chats the bot has actually joined.
 */
@ApiTags("Lark")
@Controller("lark")
export class LarkController {
  constructor(private readonly larkService: LarkService) {}

  @Get("history")
  @RequirePermission(PermissionAction.List, "LarkMessage")
  @ApiOperation({ summary: "Get chat history from Lark group" })
  @ApiBearerAuth()
  @ApiResponse({ type: Object })
  @UseGuards(AuthGuard("jwt"))
  async getChatHistory(@Query() dto: LarkChatHistoryDto) {
    return await this.larkService.getClient(dto.appId).getChatHistory(dto);
  }

  @Post("send-text")
  @RequirePermission(PermissionAction.Create, "LarkMessage")
  @ApiOperation({ summary: "Send a text message to a user or group" })
  @ApiBearerAuth()
  @ApiResponse({ type: Object })
  @UseGuards(AuthGuard("jwt"))
  async sendText(@Body() dto: LarkSendTextDto) {
    return await this.larkService.getClient(dto.appId).sendText(dto);
  }

  /**
   * Lark pushes message events to this callback. There is no human user
   * session to attach a JWT to; Lark is the caller and authenticates itself
   * via the Verification Token carried in every plain callback (and via the
   * encrypt key for encrypted callbacks) — see LarkService.handleWebhook,
   * which also resolves which configured app the callback belongs to.
   * @NoGuard() opens the endpoint so the global default JWT guard does not
   * reject these callbacks with 401.
   */
  @Post("webhook")
  @ApiOperation({ summary: "Lark Webhook Callback" })
  @ApiResponse({ type: Object })
  @HttpCode(HttpStatus.OK)
  @NoGuard()
  async webhook(@Body() dto: LarkWebhookDto) {
    return await this.larkService.handleWebhook(dto);
  }
}
