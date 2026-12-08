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

import { WorkEvaluationSettingsService } from "./work-evaluation-settings.service";
import { WorkEvaluationRunService } from "./work-evaluation-run.service";
import { WorkEvaluationSubjectService } from "./work-evaluation-subject.service";
import { WORK_EVALUATION_SUBJECT_KIND } from "./work-evaluation.constants";
import {
  CreateWorkEvaluationRuleSetVersionRequestDto,
  CreateWorkEvaluationSubjectRequestDto,
  CreateWorkEvaluationCriterionRequestDto,
  GetWorkEvaluationByIdRequestDto,
  GetWorkEvaluationHomeGroundRequestDto,
  ListWorkEvaluationRuleSetVersionsRequestDto,
  ListWorkEvaluationRuleSetVersionsResponseDto,
  ListWorkEvaluationResultsRequestDto,
  ListWorkEvaluationResultsResponseDto,
  ListWorkEvaluationRunsRequestDto,
  ListWorkEvaluationRunsResponseDto,
  ListWorkEvaluationSubjectsRequestDto,
  ListWorkEvaluationSubjectsResponseDto,
  StartWorkEvaluationRunRequestDto,
  UpdateWorkEvaluationHomeGroundRequestDto,
  UpdateWorkEvaluationSettingsRequestDto,
  WorkEvaluationCriterionResponseDto,
  WorkEvaluationRuleSetVersionResponseDto,
  WorkEvaluationHomeGroundResponseDto,
  WorkEvaluationSettingsResponseDto,
  WorkEvaluationResultResponseDto,
  WorkEvaluationRunAcceptedResponseDto,
  WorkEvaluationRunResponseDto,
  WorkEvaluationSubjectResponseDto,
} from "./work-evaluation.dto";

/**
 * Work-evaluation administration surface.
 *
 * Criteria versions, cadence settings, home-ground declarations, subject
 * listing, run triggering and result reads. Evidence ingest is handled by
 * WorkEvaluationEvidenceController.
 *
 * The skeleton owns the run lifecycle, result immutability and subject
 * registry — this controller only bridges the feature's DTO surface.
 */
@ApiTags("Work Evaluation")
@ApiBearerAuth()
@Controller("work-evaluation")
export class WorkEvaluationController {
  constructor(
    private readonly settings: WorkEvaluationSettingsService,
    private readonly runs: WorkEvaluationRunService,
    private readonly subjectDirectory: WorkEvaluationSubjectService,
    private readonly criteria: EvaluationCriteriaService,
  ) {}

  // --- Criteria versions -------------------------------------------------

  @Get("rule-set-versions")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationRuleSetVersion)
  @ApiOperation({ summary: 'List criteria versions for kind "developer"' })
  @ApiResponse({ status: 200, type: ListWorkEvaluationRuleSetVersionsResponseDto })
  async listRuleSetVersions(@Query() query: ListWorkEvaluationRuleSetVersionsRequestDto) {
    return this.criteria.listVersions({ subjectKind: WORK_EVALUATION_SUBJECT_KIND, ...query });
  }

  @Post("rule-set-versions")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.EvaluationRuleSetVersion)
  @ApiOperation({ summary: 'Create a new criteria version (draft) for kind "developer"' })
  @ApiResponse({ status: 201, type: WorkEvaluationRuleSetVersionResponseDto })
  async createRuleSetVersion(@Body() body: CreateWorkEvaluationRuleSetVersionRequestDto) {
    return this.criteria.createVersion({
      subjectKind: WORK_EVALUATION_SUBJECT_KIND,
      standardKey: body.standardKey,
      version: body.version,
      description: body.description,
      metadata: body.metadata as Record<string, unknown> | undefined,
    });
  }

  @Get("rule-set-versions/:id")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.EvaluationRuleSetVersion)
  @ApiOperation({ summary: "Get one criteria version (kind guard enforced)" })
  @ApiResponse({ status: 200, type: WorkEvaluationRuleSetVersionResponseDto })
  async getRuleSetVersion(@Param() params: GetWorkEvaluationByIdRequestDto) {
    const version = await this.criteria.getVersion(params.id);
    if (version.subjectKind !== WORK_EVALUATION_SUBJECT_KIND) {
      throw new NotFoundException(`Criteria version ${params.id} is not of kind "${WORK_EVALUATION_SUBJECT_KIND}"`);
    }
    return version;
  }

  @Post("rule-set-versions/:id/publish")
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.EvaluationRuleSetVersion)
  @ApiOperation({ summary: "Publish a criteria version (one-way, requires at least one criterion)" })
  @ApiResponse({ status: 200, type: WorkEvaluationRuleSetVersionResponseDto })
  async publishRuleSetVersion(@Param() params: GetWorkEvaluationByIdRequestDto) {
    const version = await this.criteria.getVersion(params.id);
    if (version.subjectKind !== WORK_EVALUATION_SUBJECT_KIND) {
      throw new NotFoundException(`Criteria version ${params.id} is not of kind "${WORK_EVALUATION_SUBJECT_KIND}"`);
    }
    return this.criteria.publishVersion(params.id);
  }

  @Get("rule-set-versions/:id/criteria")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationCriterion)
  @ApiOperation({ summary: "List criteria of one version" })
  @ApiResponse({ type: WorkEvaluationCriterionResponseDto, isArray: true })
  async listCriteria(@Param() params: GetWorkEvaluationByIdRequestDto) {
    const version = await this.criteria.getVersion(params.id);
    if (version.subjectKind !== WORK_EVALUATION_SUBJECT_KIND) {
      throw new NotFoundException(`Criteria version ${params.id} is not of kind "${WORK_EVALUATION_SUBJECT_KIND}"`);
    }
    return this.criteria.listCriteria(params.id);
  }

  @Post("rule-set-versions/:id/criteria")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.EvaluationCriterion)
  @ApiOperation({ summary: "Add a criterion to a draft version" })
  @ApiResponse({ status: 201, type: WorkEvaluationCriterionResponseDto })
  async addCriterion(
    @Param() params: GetWorkEvaluationByIdRequestDto,
    @Body() body: CreateWorkEvaluationCriterionRequestDto,
  ) {
    const version = await this.criteria.getVersion(params.id);
    if (version.subjectKind !== WORK_EVALUATION_SUBJECT_KIND) {
      throw new NotFoundException(`Criteria version ${params.id} is not of kind "${WORK_EVALUATION_SUBJECT_KIND}"`);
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
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.WorkEvaluationSettings)
  @ApiOperation({ summary: "Get evaluation cadence and the latest complete calendar window" })
  @ApiResponse({ status: 200, type: WorkEvaluationSettingsResponseDto })
  getSettings() {
    return this.settings.getSettings();
  }

  @Put("settings")
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.WorkEvaluationSettings)
  @ApiOperation({ summary: "Update evaluation cadence" })
  @ApiResponse({ status: 200, type: WorkEvaluationSettingsResponseDto })
  updateSettings(@Body() body: UpdateWorkEvaluationSettingsRequestDto) {
    return this.settings.updateSettings(body);
  }

  // --- Home ground -------------------------------------------------------

  @Put("home-ground")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.WorkEvaluationHomeGround)
  @ApiOperation({ summary: "Declare (or re-declare) a member's persistent specialty circle" })
  @ApiResponse({ status: 200, type: WorkEvaluationHomeGroundResponseDto })
  declareHomeGround(@Body() body: UpdateWorkEvaluationHomeGroundRequestDto) {
    return this.settings.declareHomeGround(body);
  }

  @Get("home-ground")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.WorkEvaluationHomeGround)
  @ApiOperation({ summary: "Get one member's persistent home-ground declaration" })
  @ApiResponse({ status: 200, type: WorkEvaluationHomeGroundResponseDto })
  getHomeGround(@Query() query: GetWorkEvaluationHomeGroundRequestDto) {
    return this.settings.getHomeGround(query.developerId);
  }

  // --- Subjects ----------------------------------------------------------

  @Post("subjects")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.EvaluationSubject)
  @ApiOperation({ summary: "Register a member without starting an evaluation" })
  @ApiResponse({ status: 201, type: WorkEvaluationSubjectResponseDto })
  registerSubject(@Body() body: CreateWorkEvaluationSubjectRequestDto) {
    return this.subjectDirectory.registerMember(body.developerId);
  }

  @Get("subjects")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationSubject)
  @ApiOperation({ summary: 'List this feature\'s evaluation subjects (kind "developer")' })
  @ApiResponse({ status: 200, type: ListWorkEvaluationSubjectsResponseDto })
  listSubjects(@Query() query: ListWorkEvaluationSubjectsRequestDto) {
    return this.subjectDirectory.listSubjects(query);
  }

  // --- Evaluation runs ---------------------------------------------------

  @Post("runs")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.EvaluationRun)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Dispatch a run (fire-and-forget). The caller polls `GET /work-evaluation/runs` for its row.",
  })
  @ApiResponse({ status: 202, type: WorkEvaluationRunAcceptedResponseDto })
  async startRun(
    @Body() body: StartWorkEvaluationRunRequestDto,
    @Req() request: UserRequest,
  ): Promise<WorkEvaluationRunAcceptedResponseDto> {
    const runId = await this.runs.startRun({
      ...body,
      requestedBy: request.user.userId,
    });
    return { accepted: true, runId };
  }

  @Get("runs")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationRun)
  @ApiOperation({ summary: "List runs for a subject (newest first)" })
  @ApiResponse({ status: 200, type: ListWorkEvaluationRunsResponseDto })
  listRuns(@Query() query: ListWorkEvaluationRunsRequestDto) {
    return this.runs.listRuns(query);
  }

  @Get("runs/:id")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.EvaluationRun)
  @ApiOperation({ summary: "Get one run by id" })
  @ApiResponse({ status: 200, type: WorkEvaluationRunResponseDto })
  getRun(@Param() params: GetWorkEvaluationByIdRequestDto) {
    return this.runs.getRun(params.id);
  }

  @Get("runs/:id/result")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.EvaluationResult)
  @ApiOperation({ summary: "Get the result for a specific run" })
  @ApiResponse({ status: 200, type: WorkEvaluationResultResponseDto })
  getResultForRun(@Param() params: GetWorkEvaluationByIdRequestDto) {
    return this.runs.getResultForRun(params.id);
  }

  // --- Evaluation results ------------------------------------------------

  @Get("results")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.EvaluationResult)
  @ApiOperation({ summary: "List archived results for a subject (newest first)" })
  @ApiResponse({ status: 200, type: ListWorkEvaluationResultsResponseDto })
  listResults(@Query() query: ListWorkEvaluationResultsRequestDto) {
    return this.runs.listResults(query);
  }

  @Get("results/:id")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.EvaluationResult)
  @ApiOperation({ summary: "Get one archived result by id" })
  @ApiResponse({ status: 200, type: WorkEvaluationResultResponseDto })
  getResult(@Param() params: GetWorkEvaluationByIdRequestDto) {
    return this.runs.getResult(params.id);
  }
}
