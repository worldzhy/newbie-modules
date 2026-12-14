import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { PermissionAction, Prisma } from "@generated/prisma/client";
import { RequirePermission } from "@modules/security/authorization/require-permission.decorator";
import { UserRequest } from "@modules/security/security.interface";

import { PenetrationTestingTestObjectService } from "./assets/penetration-testing-test-object.service";
import { PenetrationTestingTargetService } from "./assets/penetration-testing-target.service";
import { PenetrationTestingConfigurationService } from "./configurations/penetration-testing-configuration.service";
import { PenetrationTestingExecutionService } from "./evidence/penetration-testing-execution.service";
import {
  CreatePenetrationTestingTargetRequestDto,
  CreatePenetrationTestingTestObjectRequestDto,
  ListPenetrationTestingExecutionsRequestDto,
  ListPenetrationTestingExecutionsResponseDto,
  ListPenetrationTestingFindingsRequestDto,
  ListPenetrationTestingFindingsResponseDto,
  ListPenetrationTestingResultsRequestDto,
  ListPenetrationTestingResultsResponseDto,
  ListPenetrationTestingRunsRequestDto,
  ListPenetrationTestingRunsResponseDto,
  ListPenetrationTestingTargetsRequestDto,
  ListPenetrationTestingTestObjectsRequestDto,
  PenetrationTestingConfigurationResponseDto,
  PenetrationTestingExecutionParamsDto,
  PenetrationTestingExecutionResponseDto,
  PenetrationTestingPlaybookListResponseDto,
  PenetrationTestingRunAcceptedResponseDto,
  PenetrationTestingRunParamsDto,
  PenetrationTestingRunResponseDto,
  PenetrationTestingTargetListResponseDto,
  PenetrationTestingTargetMaterialResponseDto,
  PenetrationTestingTargetParamsDto,
  PenetrationTestingTargetRegistrationResponseDto,
  PenetrationTestingTestObjectListResponseDto,
  PenetrationTestingTestObjectResponseDto,
  PenetrationTestingVerificationChallengeResponseDto,
  PenetrationTestingVerificationCheckResponseDto,
  SavePenetrationTestingScopeRequestDto,
  StartPenetrationTestingRunRequestDto,
  StopPenetrationTestingRunRequestDto,
  UpdatePenetrationTestingTargetRequestDto,
  UpdatePenetrationTestingVerificationBypassRequestDto,
} from "./penetration-testing.dto";
import { PENETRATION_TESTING_PLAYBOOKS } from "./penetration-testing.constants";
import { PenetrationTestingRunService } from "./runs/penetration-testing-run.service";

/**
 * Penetration-testing HTTP surface (ADR-078, ADR-080). Global authentication
 * establishes the session and each route declares its atomic permission.
 * Configuration and run admission stay in the module so every caller shares one
 * fail-closed implementation.
 */
@ApiTags("Penetration Testing")
@ApiBearerAuth()
@Controller("penetration-testing")
export class PenetrationTestingController {
  constructor(
    private readonly targets: PenetrationTestingTargetService,
    private readonly configurations: PenetrationTestingConfigurationService,
    private readonly testObjects: PenetrationTestingTestObjectService,
    private readonly runs: PenetrationTestingRunService,
    private readonly executions: PenetrationTestingExecutionService,
  ) {}

  // --- Targets -----------------------------------------------------------

  @Post("targets")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.PenetrationTestingTarget)
  @ApiOperation({ summary: "Register (or refresh) a web target and return its ownership token" })
  @ApiResponse({ status: 201, type: PenetrationTestingTargetRegistrationResponseDto })
  async createTarget(
    @Body() body: CreatePenetrationTestingTargetRequestDto,
  ): Promise<PenetrationTestingTargetRegistrationResponseDto> {
    return this.targets.create(body);
  }

  @Patch("targets/:subjectId")
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.PenetrationTestingTarget)
  @ApiOperation({
    summary: "Patch declared target material; a changed environment, port set or path map resets verification",
  })
  @ApiOkResponse({ type: PenetrationTestingTargetMaterialResponseDto })
  async updateTarget(
    @Param() params: PenetrationTestingTargetParamsDto,
    @Body() body: UpdatePenetrationTestingTargetRequestDto,
  ): Promise<PenetrationTestingTargetMaterialResponseDto> {
    return this.targets.update(params.subjectId, body);
  }

  @Delete("targets/:subjectId")
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(PermissionAction.Delete, Prisma.ModelName.PenetrationTestingTarget)
  @ApiOperation({
    summary: "Delete one target with its configuration, test objects, execution audit and run history",
    description: "Rejected with 409 while a run of the target is queued or running.",
  })
  @ApiResponse({ status: 204, description: "The target and everything scoped to it are gone." })
  async deleteTarget(@Param() params: PenetrationTestingTargetParamsDto): Promise<void> {
    await this.targets.delete(params.subjectId);
  }

  @Get("targets")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.PenetrationTestingTarget)
  @ApiOperation({ summary: "List registered targets with verification state; the token is never returned" })
  @ApiOkResponse({ type: PenetrationTestingTargetListResponseDto })
  async listTargets(
    @Query() query: ListPenetrationTestingTargetsRequestDto,
  ): Promise<PenetrationTestingTargetListResponseDto> {
    return { targets: await this.targets.list(query) };
  }

  @Get("targets/:subjectId")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.PenetrationTestingTarget)
  @ApiOperation({ summary: "Read one target's declared material and verification state" })
  @ApiOkResponse({ type: PenetrationTestingTargetMaterialResponseDto })
  async getTarget(
    @Param() params: PenetrationTestingTargetParamsDto,
  ): Promise<PenetrationTestingTargetMaterialResponseDto> {
    return this.targets.material(params.subjectId);
  }

  @Post("targets/:subjectId/verification")
  @HttpCode(HttpStatus.OK)
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.PenetrationTestingTarget)
  @ApiOperation({ summary: "Return the ownership token and both publish placements" })
  @ApiOkResponse({ type: PenetrationTestingVerificationChallengeResponseDto })
  async getVerificationChallenge(
    @Param() params: PenetrationTestingTargetParamsDto,
  ): Promise<PenetrationTestingVerificationChallengeResponseDto> {
    return this.targets.verificationChallenge(params.subjectId);
  }

  @Post("targets/:subjectId/verification/check")
  @HttpCode(HttpStatus.OK)
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.PenetrationTestingTarget)
  @ApiOperation({ summary: "Probe the published token (DNS TXT first, then well-known) and persist the outcome" })
  @ApiOkResponse({ type: PenetrationTestingVerificationCheckResponseDto })
  async checkVerification(
    @Param() params: PenetrationTestingTargetParamsDto,
  ): Promise<PenetrationTestingVerificationCheckResponseDto> {
    return this.targets.checkVerification(params.subjectId);
  }

  @Patch("targets/:subjectId/verification-bypass")
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.PenetrationTestingTarget)
  @ApiOperation({
    summary: "Toggle the ownership-verification bypass; when on, runs no longer require VERIFIED (ADR-083)",
  })
  @ApiOkResponse({ type: PenetrationTestingTargetMaterialResponseDto })
  async updateVerificationBypass(
    @Param() params: PenetrationTestingTargetParamsDto,
    @Body() body: UpdatePenetrationTestingVerificationBypassRequestDto,
  ): Promise<PenetrationTestingTargetMaterialResponseDto> {
    return this.targets.setVerificationBypass(params.subjectId, body.skipVerification);
  }

  // --- Execution scope ----------------------------------------------------

  @Get("targets/:subjectId/configuration")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.PenetrationTestingConfiguration)
  @ApiOperation({
    summary: "Read the target's execution scope (shared CIDRs, optional L4 window) and per-level readiness",
  })
  @ApiOkResponse({ type: PenetrationTestingConfigurationResponseDto })
  async getConfiguration(
    @Param() params: PenetrationTestingTargetParamsDto,
  ): Promise<PenetrationTestingConfigurationResponseDto> {
    return this.configurations.read(params.subjectId);
  }

  @Put("targets/:subjectId/configuration")
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.PenetrationTestingConfiguration)
  @ApiOperation({ summary: "Replace the target's execution scope; every level shares it" })
  @ApiOkResponse({ type: PenetrationTestingConfigurationResponseDto })
  async saveConfiguration(
    @Param() params: PenetrationTestingTargetParamsDto,
    @Body() body: SavePenetrationTestingScopeRequestDto,
  ): Promise<PenetrationTestingConfigurationResponseDto> {
    return this.configurations.saveScope(params.subjectId, body);
  }

  // --- L4 test objects ---------------------------------------------------

  @Post("test-objects")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.PenetrationTestingTestObject)
  @ApiOperation({ summary: "Register a disposable object an L4 playbook may destroy" })
  @ApiResponse({ status: 201, type: PenetrationTestingTestObjectResponseDto })
  async createTestObject(
    @Body() body: CreatePenetrationTestingTestObjectRequestDto,
    @Req() request: UserRequest,
  ): Promise<PenetrationTestingTestObjectResponseDto> {
    return this.testObjects.create({ ...body, createdBy: request.user.userId });
  }

  @Get("test-objects")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.PenetrationTestingTestObject)
  @ApiOperation({ summary: "List a subject's L4 test objects, newest first" })
  @ApiOkResponse({ type: PenetrationTestingTestObjectListResponseDto })
  async listTestObjects(
    @Query() query: ListPenetrationTestingTestObjectsRequestDto,
  ): Promise<PenetrationTestingTestObjectListResponseDto> {
    return { testObjects: await this.testObjects.list(query.subjectId) };
  }

  // --- Playbooks ---------------------------------------------------------

  @Get("playbooks")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.PenetrationTestingTarget)
  @ApiOperation({ summary: "The fixed L4 playbook catalogue (a projection of code constants)" })
  @ApiOkResponse({ type: PenetrationTestingPlaybookListResponseDto })
  listPlaybooks(): PenetrationTestingPlaybookListResponseDto {
    return { playbooks: PENETRATION_TESTING_PLAYBOOKS.map((playbook) => ({ ...playbook })) };
  }

  // --- Runs --------------------------------------------------------------

  @Post("runs")
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.EvaluationRun)
  @ApiOperation({
    summary: "Dispatch one L1–L4 run from the target's execution scope plus this level's inputs",
  })
  @ApiResponse({ status: 202, type: PenetrationTestingRunAcceptedResponseDto })
  async startRun(
    @Body() body: StartPenetrationTestingRunRequestDto,
    @Req() request: UserRequest,
  ): Promise<PenetrationTestingRunAcceptedResponseDto> {
    return this.runs.startRun({
      subjectId: body.subjectId,
      level: body.level,
      findingId: body.findingId,
      attackClass: body.attackClass,
      playbookId: body.playbookId,
      testObjectId: body.testObjectId,
      requestedBy: request.user.userId,
    });
  }

  @Get("runs")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationRun)
  @ApiOperation({ summary: "List this feature's runs, newest first" })
  @ApiOkResponse({ type: ListPenetrationTestingRunsResponseDto })
  async listRuns(@Query() query: ListPenetrationTestingRunsRequestDto) {
    return this.runs.listRuns({
      subjectId: query.subjectId,
      status: query.status,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get("runs/:runId")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.EvaluationRun)
  @ApiOperation({ summary: "Read one run and its immutable configuration snapshot" })
  @ApiOkResponse({ type: PenetrationTestingRunResponseDto })
  getRun(@Param() params: PenetrationTestingRunParamsDto) {
    return this.runs.getRun(params.runId);
  }

  @Patch("runs/:runId/stop")
  @HttpCode(HttpStatus.OK)
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.EvaluationRun)
  @ApiOperation({
    summary: "Stop a QUEUED or RUNNING run — transitions to CANCELLED; terminal runs are a no-op",
  })
  @ApiOkResponse({
    description: "Returns { runId, status } where status is CANCELLED, the prior terminal status, or NOT_FOUND",
  })
  async stopRun(
    @Param() params: PenetrationTestingRunParamsDto,
    @Body() body: StopPenetrationTestingRunRequestDto,
    @Req() request: UserRequest,
  ) {
    return this.runs.stopRun(params.runId, request.user.userId, body.reason);
  }

  // --- Findings / results ------------------------------------------------

  @Get("findings")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationFinding)
  @ApiOperation({ summary: "List findings for one subject (anchored, so other features never mix in)" })
  @ApiOkResponse({ type: ListPenetrationTestingFindingsResponseDto })
  async listFindings(@Query() query: ListPenetrationTestingFindingsRequestDto) {
    return this.runs.listFindings({
      subjectId: query.subjectId,
      standardKey: query.standardKey,
      status: query.status,
      severity: query.severity,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get("results")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationResult)
  @ApiOperation({ summary: "List archived results for one subject, newest first" })
  @ApiOkResponse({ type: ListPenetrationTestingResultsResponseDto })
  async listResults(@Query() query: ListPenetrationTestingResultsRequestDto) {
    return this.runs.listResults({
      subjectId: query.subjectId,
      ruleSetVersionId: query.ruleSetVersionId,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  // --- Executions --------------------------------------------------------

  @Get("executions")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.PenetrationTestingExecution)
  @ApiOperation({
    summary:
      "List execution audit rows — the destructive-action trail is visible here even when the skeleton run is orphaned",
  })
  @ApiOkResponse({ type: ListPenetrationTestingExecutionsResponseDto })
  async listExecutions(@Query() query: ListPenetrationTestingExecutionsRequestDto) {
    const { records, total, limit, offset } = await this.executions.list({
      subjectId: query.subjectId,
      runId: query.runId,
      level: query.level,
      outcome: query.outcome,
      limit: query.pageSize,
      offset: query.page != null ? (query.page - 1) * (query.pageSize ?? 50) : undefined,
    });
    return { records, total, page: offset / limit + 1, pageSize: limit };
  }

  @Get("executions/:auditId")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.PenetrationTestingExecution)
  @ApiOperation({ summary: "Read one execution audit row by its correlation id" })
  @ApiOkResponse({ type: PenetrationTestingExecutionResponseDto })
  async getExecution(@Param() params: PenetrationTestingExecutionParamsDto) {
    return this.executions.findByAuditId(params.auditId);
  }
}
