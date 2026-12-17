import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { PermissionAction, Prisma } from "@generated/prisma/client";
import { RequirePermission } from "@modules/security/authorization/require-permission.decorator";
import { UserRequest } from "@modules/security/security.interface";
import { EvaluationCriteriaService } from "@modules/evaluation/evaluation-criteria.service";

import { DeveloperEvaluationSettingsService } from "./developer-evaluation-settings.service";
import { DeveloperEvaluationRunService } from "./developer-evaluation-run.service";
import { DeveloperEvaluationSubjectService } from "./developer-evaluation-subject.service";
import { DEVELOPER_EVALUATION_SUBJECT_KIND } from "./developer-evaluation.constants";
import {
  CreateDeveloperEvaluationRuleSetVersionRequestDto,
  CreateDeveloperEvaluationSubjectRequestDto,
  CreateDeveloperEvaluationCriterionRequestDto,
  GetDeveloperEvaluationByIdRequestDto,
  GetDeveloperEvaluationHomeGroundRequestDto,
  ListDeveloperEvaluationRuleSetVersionsRequestDto,
  ListDeveloperEvaluationRuleSetVersionsResponseDto,
  ListDeveloperEvaluationResultsRequestDto,
  ListDeveloperEvaluationResultsResponseDto,
  ListDeveloperEvaluationRunsRequestDto,
  ListDeveloperEvaluationRunsResponseDto,
  ListDeveloperEvaluationSubjectsRequestDto,
  ListDeveloperEvaluationSubjectsResponseDto,
  DispatchDeveloperEvaluationRunRequestDto,
  UpdateDeveloperEvaluationHomeGroundRequestDto,
  UpdateDeveloperEvaluationSettingsRequestDto,
  DeveloperEvaluationCriterionResponseDto,
  DeveloperEvaluationRuleSetVersionResponseDto,
  DeveloperEvaluationHomeGroundResponseDto,
  DeveloperEvaluationSettingsResponseDto,
  DeveloperEvaluationResultResponseDto,
  DeveloperEvaluationRunAcceptedResponseDto,
  DeveloperEvaluationRunResponseDto,
  DeveloperEvaluationSubjectResponseDto,
} from "./developer-evaluation.dto";

/**
 * Work-evaluation administration surface.
 *
 * Criteria versions, cadence settings, home-ground declarations, subject
 * listing, run triggering and result reads. Evidence ingest is handled by
 * DeveloperEvaluationEvidenceController.
 *
 * The skeleton owns the run lifecycle, result immutability and subject
 * registry — this controller only bridges the feature's DTO surface.
 */
@ApiTags("Developer Evaluation")
@ApiBearerAuth()
@Controller("developer-evaluation")
export class DeveloperEvaluationController {
  constructor(
    private readonly settings: DeveloperEvaluationSettingsService,
    private readonly runs: DeveloperEvaluationRunService,
    private readonly subjectDirectory: DeveloperEvaluationSubjectService,
    private readonly criteria: EvaluationCriteriaService,
  ) {}

  // --- Criteria versions -------------------------------------------------

  @Get("rule-set-versions")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationRuleSetVersion)
  @ApiOperation({ summary: 'List criteria versions for kind "developer"' })
  @ApiResponse({ status: 200, type: ListDeveloperEvaluationRuleSetVersionsResponseDto })
  async listRuleSetVersions(@Query() query: ListDeveloperEvaluationRuleSetVersionsRequestDto) {
    return this.criteria.listVersions({ subjectKind: DEVELOPER_EVALUATION_SUBJECT_KIND, ...query });
  }

  @Post("rule-set-versions")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.EvaluationRuleSetVersion)
  @ApiOperation({ summary: 'Create a new criteria version (draft) for kind "developer"' })
  @ApiResponse({ status: 201, type: DeveloperEvaluationRuleSetVersionResponseDto })
  async createRuleSetVersion(@Body() body: CreateDeveloperEvaluationRuleSetVersionRequestDto) {
    return this.criteria.createVersion({
      subjectKind: DEVELOPER_EVALUATION_SUBJECT_KIND,
      standardKey: body.standardKey,
      version: body.version,
      description: body.description,
      metadata: body.metadata as Record<string, unknown> | undefined,
    });
  }

  @Get("rule-set-versions/:id")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.EvaluationRuleSetVersion)
  @ApiOperation({ summary: "Get one criteria version (kind guard enforced)" })
  @ApiResponse({ status: 200, type: DeveloperEvaluationRuleSetVersionResponseDto })
  async getRuleSetVersion(@Param() params: GetDeveloperEvaluationByIdRequestDto) {
    const version = await this.criteria.getVersion(params.id);
    if (version.subjectKind !== DEVELOPER_EVALUATION_SUBJECT_KIND) {
      throw new NotFoundException(
        `Criteria version ${params.id} is not of kind "${DEVELOPER_EVALUATION_SUBJECT_KIND}"`,
      );
    }
    return version;
  }

  @Post("rule-set-versions/:id/publish")
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.EvaluationRuleSetVersion)
  @ApiOperation({ summary: "Publish a criteria version (one-way, requires at least one criterion)" })
  @ApiResponse({ status: 200, type: DeveloperEvaluationRuleSetVersionResponseDto })
  async publishRuleSetVersion(@Param() params: GetDeveloperEvaluationByIdRequestDto) {
    const version = await this.criteria.getVersion(params.id);
    if (version.subjectKind !== DEVELOPER_EVALUATION_SUBJECT_KIND) {
      throw new NotFoundException(
        `Criteria version ${params.id} is not of kind "${DEVELOPER_EVALUATION_SUBJECT_KIND}"`,
      );
    }
    return this.criteria.publishVersion(params.id);
  }

  @Get("rule-set-versions/:id/criteria")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationCriterion)
  @ApiOperation({ summary: "List criteria of one version" })
  @ApiResponse({ type: DeveloperEvaluationCriterionResponseDto, isArray: true })
  async listCriteria(@Param() params: GetDeveloperEvaluationByIdRequestDto) {
    const version = await this.criteria.getVersion(params.id);
    if (version.subjectKind !== DEVELOPER_EVALUATION_SUBJECT_KIND) {
      throw new NotFoundException(
        `Criteria version ${params.id} is not of kind "${DEVELOPER_EVALUATION_SUBJECT_KIND}"`,
      );
    }
    return this.criteria.listCriteria(params.id);
  }

  @Post("rule-set-versions/:id/criteria")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.EvaluationCriterion)
  @ApiOperation({ summary: "Add a criterion to a draft version" })
  @ApiResponse({ status: 201, type: DeveloperEvaluationCriterionResponseDto })
  async addCriterion(
    @Param() params: GetDeveloperEvaluationByIdRequestDto,
    @Body() body: CreateDeveloperEvaluationCriterionRequestDto,
  ) {
    const version = await this.criteria.getVersion(params.id);
    if (version.subjectKind !== DEVELOPER_EVALUATION_SUBJECT_KIND) {
      throw new NotFoundException(
        `Criteria version ${params.id} is not of kind "${DEVELOPER_EVALUATION_SUBJECT_KIND}"`,
      );
    }
    return this.criteria.addCriterion(params.id, {
      criterionKey: body.criterionKey,
      kind: body.kind,
      name: body.name,
      description: body.description,
      metadata: body.metadata as Record<string, unknown> | undefined,
    });
  }

  // --- Cadence settings --------------------------------------------------

  @Get("settings")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.DeveloperEvaluationSettings)
  @ApiOperation({ summary: "Get evaluation cadence and the latest complete calendar window" })
  @ApiResponse({ status: 200, type: DeveloperEvaluationSettingsResponseDto })
  getSettings() {
    return this.settings.getSettings();
  }

  @Put("settings")
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.DeveloperEvaluationSettings)
  @ApiOperation({ summary: "Update evaluation cadence" })
  @ApiResponse({ status: 200, type: DeveloperEvaluationSettingsResponseDto })
  updateSettings(@Body() body: UpdateDeveloperEvaluationSettingsRequestDto) {
    return this.settings.updateSettings(body);
  }

  // --- Home ground -------------------------------------------------------

  @Put("home-ground")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.DeveloperEvaluationHomeGround)
  @ApiOperation({ summary: "Declare (or re-declare) a member's persistent specialty circle" })
  @ApiResponse({ status: 200, type: DeveloperEvaluationHomeGroundResponseDto })
  declareHomeGround(@Body() body: UpdateDeveloperEvaluationHomeGroundRequestDto) {
    return this.settings.declareHomeGround(body);
  }

  @Get("home-ground")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.DeveloperEvaluationHomeGround)
  @ApiOperation({ summary: "Get one member's persistent home-ground declaration" })
  @ApiResponse({ status: 200, type: DeveloperEvaluationHomeGroundResponseDto })
  getHomeGround(@Query() query: GetDeveloperEvaluationHomeGroundRequestDto) {
    return this.settings.getHomeGround(query.developerId);
  }

  // --- Subjects ----------------------------------------------------------

  @Post("subjects")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.EvaluationSubject)
  @ApiOperation({ summary: "Register a member without starting an evaluation" })
  @ApiResponse({ status: 201, type: DeveloperEvaluationSubjectResponseDto })
  registerSubject(@Body() body: CreateDeveloperEvaluationSubjectRequestDto) {
    return this.subjectDirectory.registerMember(body.developerId);
  }

  @Get("subjects")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationSubject)
  @ApiOperation({ summary: 'List this feature\'s evaluation subjects (kind "developer")' })
  @ApiResponse({ status: 200, type: ListDeveloperEvaluationSubjectsResponseDto })
  listSubjects(@Query() query: ListDeveloperEvaluationSubjectsRequestDto) {
    return this.subjectDirectory.listSubjects(query);
  }

  // --- Evaluation runs ---------------------------------------------------

  @Post("runs")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.EvaluationRun)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Dispatch a run (fire-and-forget). The caller polls `GET /developer-evaluation/runs` for its row.",
  })
  @ApiResponse({ status: 202, type: DeveloperEvaluationRunAcceptedResponseDto })
  async startRun(
    @Body() body: DispatchDeveloperEvaluationRunRequestDto,
    @Req() request: UserRequest,
  ): Promise<DeveloperEvaluationRunAcceptedResponseDto> {
    const runId = await this.runs.startRun({
      ...body,
      requestedBy: request.user.userId,
    });
    return { accepted: true, runId };
  }

  @Get("runs")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationRun)
  @ApiOperation({ summary: "List runs for a subject (newest first)" })
  @ApiResponse({ status: 200, type: ListDeveloperEvaluationRunsResponseDto })
  listRuns(@Query() query: ListDeveloperEvaluationRunsRequestDto) {
    return this.runs.listRuns(query);
  }

  @Get("runs/:id")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.EvaluationRun)
  @ApiOperation({ summary: "Get one run by id" })
  @ApiResponse({ status: 200, type: DeveloperEvaluationRunResponseDto })
  getRun(@Param() params: GetDeveloperEvaluationByIdRequestDto) {
    return this.runs.getRun(params.id);
  }

  @Get("runs/:id/result")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.EvaluationResult)
  @ApiOperation({ summary: "Get the result for a specific run" })
  @ApiResponse({ status: 200, type: DeveloperEvaluationResultResponseDto })
  getResultForRun(@Param() params: GetDeveloperEvaluationByIdRequestDto) {
    return this.runs.getResultForRun(params.id);
  }

  // --- Evaluation results ------------------------------------------------

  @Get("results")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationResult)
  @ApiOperation({ summary: "List archived results for a subject (newest first)" })
  @ApiResponse({ status: 200, type: ListDeveloperEvaluationResultsResponseDto })
  listResults(@Query() query: ListDeveloperEvaluationResultsRequestDto) {
    return this.runs.listResults(query);
  }

  @Get("results/:id")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.EvaluationResult)
  @ApiOperation({ summary: "Get one archived result by id" })
  @ApiResponse({ status: 200, type: DeveloperEvaluationResultResponseDto })
  getResult(@Param() params: GetDeveloperEvaluationByIdRequestDto) {
    return this.runs.getResult(params.id);
  }
}
