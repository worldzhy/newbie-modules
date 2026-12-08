import { Body, Controller, Delete, Get, Param, Post, Query, Req } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import { PermissionAction } from "@generated/prisma/client";
import { RequirePermission } from "@modules/security/authorization/require-permission.decorator";
import { UserRequest } from "@modules/security/security.interface";

import {
  CreateDeveloperEvaluationInstallationRequestDto,
  GetDeveloperEvaluationByIdRequestDto,
  ListDeveloperEvaluationInstallationsRequestDto,
  DeveloperEvaluationInstallationCredentialResponseDto,
  DeveloperEvaluationInstallationResponseDto,
} from "../developer-evaluation.dto";
import { DeveloperEvaluationInstallationService } from "../developer-evaluation-installation.service";

/**
 * Supervisor-side enrollment API for member installation agents. Protected by
 * the platform JWT guard; ingest endpoints are token-only.
 *
 * Credentials are delivered exactly once: creation and token rotation return
 * `DeveloperEvaluationInstallationCredentialResponseDto` (installation fields plus
 * the plaintext token). GET / List never carry the token — at rest only its
 * SHA-256 hash exists.
 */
@ApiTags("Developer Evaluation / Installations")
@ApiBearerAuth()
@Controller("developer-evaluation/installations")
export class DeveloperEvaluationInstallationController {
  constructor(private readonly installations: DeveloperEvaluationInstallationService) {}

  @Post()
  @RequirePermission(PermissionAction.Create, "DeveloperEvaluationInstallation")
  @ApiOperation({ summary: "Enroll a member's installation agent (plaintext token returned once)" })
  @ApiCreatedResponse({ type: DeveloperEvaluationInstallationCredentialResponseDto })
  create(@Body() body: CreateDeveloperEvaluationInstallationRequestDto, @Req() request: UserRequest) {
    return this.installations.create(body, request.user.userId);
  }

  @Get()
  @RequirePermission(PermissionAction.List, "DeveloperEvaluationInstallation")
  @ApiOperation({ summary: "List installations" })
  @ApiOkResponse({ type: DeveloperEvaluationInstallationResponseDto, isArray: true })
  list(@Query() query: ListDeveloperEvaluationInstallationsRequestDto) {
    return this.installations.list(query);
  }

  @Get("mine")
  @ApiOperation({ summary: "List the authenticated member's own installations" })
  @ApiOkResponse({ type: DeveloperEvaluationInstallationResponseDto, isArray: true })
  listMine(@Req() request: UserRequest) {
    return this.installations.list({ developerId: request.user.userId });
  }

  @Get(":id")
  @RequirePermission(PermissionAction.Get, "DeveloperEvaluationInstallation")
  @ApiOperation({ summary: "Get one installation (no token)" })
  @ApiOkResponse({ type: DeveloperEvaluationInstallationResponseDto })
  get(@Param() params: GetDeveloperEvaluationByIdRequestDto) {
    return this.installations.get(params.id);
  }

  @Post(":id/token/regenerate")
  @RequirePermission(PermissionAction.Update, "DeveloperEvaluationInstallation")
  @ApiOperation({ summary: "Rotate the installation token (plaintext returned once)" })
  @ApiCreatedResponse({ type: DeveloperEvaluationInstallationCredentialResponseDto })
  regenerate(@Param() params: GetDeveloperEvaluationByIdRequestDto, @Req() request: UserRequest) {
    return this.installations.regenerateToken(params.id, request.user.userId);
  }

  @Delete(":id")
  @RequirePermission(PermissionAction.Delete, "DeveloperEvaluationInstallation")
  @ApiOperation({ summary: "Revoke an installation agent; subsequent ingest gets 401" })
  @ApiOkResponse()
  revoke(@Param() params: GetDeveloperEvaluationByIdRequestDto, @Req() request: UserRequest) {
    return this.installations.revoke(params.id, request.user.userId);
  }
}
