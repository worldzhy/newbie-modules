import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsDefined,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from "class-validator";
import {
  EvaluationCriterionKind,
  EvaluationResultReviewStatus,
  EvaluationRunStatus,
  DeveloperEvaluationCadence,
} from "@generated/prisma/client";
import { CommonListRequestDto, CommonListResponseDto } from "@devbie/newbie/common.dto";
import { BooleanTransformer } from "@devbie/newbie/transformers/boolean.transformer";

// --- Path params ---------------------------------------------------------

/** Path-parameter envelope for every developer-evaluation `:id` route — all ids are UUIDs. */
export class GetDeveloperEvaluationByIdRequestDto {
  @ApiProperty({ type: String, format: "uuid" })
  @IsUUID()
  id!: string;
}

// --- Criteria versions (skeleton administration, pinned to kind "developer") ---

/**
 * Structured feature metadata of a criteria version (spec §5): the floor rules
 * and the company direction statement the judgment prompt anchors on.
 */
export class DeveloperEvaluationRuleSetVersionMetadataDto {
  @ApiPropertyOptional({ description: "Floor rule thresholds JSON — reported as risks, never applied mechanically" })
  @IsOptional()
  @IsObject()
  floorRules?: object;

  @ApiPropertyOptional({ description: "Company direction statement — anchor text for every qualitative judgment" })
  @IsOptional()
  @IsString()
  companyDirectionStatement?: string;
}

/** Structured feature metadata of one criterion: anchors and calibration examples. */
export class DeveloperEvaluationCriterionMetadataDto {
  @ApiPropertyOptional({ description: "Lower anchor of the expected band" })
  @IsOptional()
  @IsNumber()
  anchorLow?: number;

  @ApiPropertyOptional({ description: "Upper anchor of the expected band" })
  @IsOptional()
  @IsNumber()
  anchorHigh?: number;

  @ApiPropertyOptional({ description: "Full-load reference baseline, published ex ante" })
  @IsOptional()
  @IsString()
  fullLoadBaseRef?: string;

  @ApiPropertyOptional({
    type: Object,
    isArray: true,
    description: 'Calibration examples: [{ level, kind: "positive"|"negative", example, rationale }]',
  })
  @IsOptional()
  @IsArray()
  @IsObject({ each: true })
  calibrationExamples?: object[];
}

export class CreateDeveloperEvaluationRuleSetVersionRequestDto {
  @ApiProperty({ description: 'Feature-defined criteria standardKey, e.g. "rubric"' })
  @IsString()
  @IsNotEmpty()
  standardKey!: string;

  @ApiProperty({ description: 'Semantic version string, e.g. "v0.1"' })
  @IsString()
  @IsNotEmpty()
  version!: string;

  @ApiPropertyOptional({ description: "Version description" })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ type: DeveloperEvaluationRuleSetVersionMetadataDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DeveloperEvaluationRuleSetVersionMetadataDto)
  metadata?: DeveloperEvaluationRuleSetVersionMetadataDto;
}

export class ListDeveloperEvaluationRuleSetVersionsRequestDto extends CommonListRequestDto {
  @ApiPropertyOptional({ description: "Filter by criteria standardKey" })
  @IsOptional()
  @IsString()
  standardKey?: string;

  @ApiPropertyOptional({ description: "Include draft (unpublished) versions — defaults to published only" })
  @IsOptional()
  @IsBoolean()
  @Transform(BooleanTransformer)
  includeDrafts?: boolean;
}

export class CreateDeveloperEvaluationCriterionRequestDto {
  @ApiProperty({ description: 'Unique criterion key inside the version, e.g. "ai-collaboration"' })
  @IsString()
  @IsNotEmpty()
  criterionKey!: string;

  // eslint-disable-next-line @darraghor/nestjs-typed/all-properties-have-explicit-defined -- registry lint cannot resolve @generated/prisma enum types and misreads this required property as optional
  @ApiProperty({
    description: 'Criterion kind: "SCORED" produces a verdict, "ASSERTION" produces a finding',
    enum: EvaluationCriterionKind,
    enumName: "EvaluationCriterionKind",
  })
  @IsDefined()
  @IsEnum(EvaluationCriterionKind)
  kind!: EvaluationCriterionKind;

  @ApiProperty({ description: "Human-readable criterion name" })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiPropertyOptional({ description: "Criterion description" })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ type: DeveloperEvaluationCriterionMetadataDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DeveloperEvaluationCriterionMetadataDto)
  metadata?: DeveloperEvaluationCriterionMetadataDto;
}

export class DeveloperEvaluationRuleSetVersionResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() kind!: string;
  @ApiProperty() standardKey!: string;
  @ApiProperty() version!: string;
  @ApiPropertyOptional() description?: string | null;
  @ApiPropertyOptional({ type: DeveloperEvaluationRuleSetVersionMetadataDto })
  metadata?: DeveloperEvaluationRuleSetVersionMetadataDto | null;
  @ApiPropertyOptional({ description: "Null while the version is a draft", type: Date })
  publishedAt?: Date | null;
  @ApiProperty() createdAt!: Date;
}

export class ListDeveloperEvaluationRuleSetVersionsResponseDto extends CommonListResponseDto<DeveloperEvaluationRuleSetVersionResponseDto> {
  @ApiProperty({ type: DeveloperEvaluationRuleSetVersionResponseDto, isArray: true })
  declare records: DeveloperEvaluationRuleSetVersionResponseDto[];
}

export class DeveloperEvaluationCriterionResponseDto {
  @ApiPropertyOptional({ description: "Row id — present on freshly created criteria" })
  id?: string;
  @ApiProperty() criterionKey!: string;
  @ApiProperty({ enum: EvaluationCriterionKind, enumName: "EvaluationCriterionKind" })
  kind!: EvaluationCriterionKind;
  @ApiProperty() name!: string;
  @ApiPropertyOptional() description?: string | null;
  @ApiPropertyOptional({ type: DeveloperEvaluationCriterionMetadataDto })
  metadata?: DeveloperEvaluationCriterionMetadataDto | null;
}

// --- Cadence settings ---------------------------------------------------

export class UpdateDeveloperEvaluationSettingsRequestDto {
  // eslint-disable-next-line @darraghor/nestjs-typed/all-properties-have-explicit-defined -- registry lint cannot resolve @generated/prisma enum types and misreads this required property as optional
  @ApiProperty({ enum: DeveloperEvaluationCadence, enumName: "DeveloperEvaluationCadence" })
  @IsDefined()
  @IsEnum(DeveloperEvaluationCadence)
  cadence!: DeveloperEvaluationCadence;
}

export class DeveloperEvaluationWindowResponseDto {
  @ApiProperty({ description: 'Calendar key, e.g. "2026-W49", "2026-11" or "2026-Q4"' })
  key!: string;
  @ApiProperty({ type: Date, description: "Inclusive Asia/Shanghai window start, serialized as UTC" })
  start!: Date;
  @ApiProperty({ type: Date, description: "Exclusive Asia/Shanghai window end, serialized as UTC" })
  end!: Date;
}

export class DeveloperEvaluationSettingsResponseDto {
  @ApiProperty({ enum: DeveloperEvaluationCadence, enumName: "DeveloperEvaluationCadence" })
  cadence!: DeveloperEvaluationCadence;
  @ApiProperty({ type: DeveloperEvaluationWindowResponseDto })
  window!: DeveloperEvaluationWindowResponseDto;
}

// --- Home ground -------------------------------------------------------

export class UpdateDeveloperEvaluationHomeGroundRequestDto {
  @ApiProperty({ description: "Who declares the specialty circle (evaluatee userId)" })
  @IsUUID()
  @IsNotEmpty()
  developerId!: string;

  @ApiProperty({ type: String, isArray: true, description: "criterionKey[] of the specialty circle" })
  @IsArray()
  @IsString({ each: true })
  homeCriteria!: string[];
}

export class DeveloperEvaluationHomeGroundResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() developerId!: string;
  @ApiProperty({ type: String, isArray: true }) homeCriteria!: string[];
  @ApiProperty() declaredAt!: Date;
}

// --- Home-ground read --------------------------------------------------

export class GetDeveloperEvaluationHomeGroundRequestDto {
  @ApiProperty({ description: "Evaluatee whose home-ground declaration is read" })
  @IsUUID()
  developerId!: string;
}

// --- Reported evidence reads --------------------------------------------

export class ListDeveloperEvaluationWorkspacesRequestDto {
  @ApiPropertyOptional({
    description: "Evaluatee whose reported workspaces are listed; defaults to the authenticated user",
  })
  @IsOptional()
  @IsUUID()
  developerId?: string;
}

export class DeveloperEvaluationWorkspaceResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() developerId!: string;
  @ApiProperty() workspaceKey!: string;
  @ApiProperty() rootPath!: string;
  @ApiPropertyOptional() installationId?: string | null;
  @ApiProperty() reportedAt!: Date;
}

export class ListDeveloperEvaluationSessionsRequestDto extends CommonListRequestDto {
  @ApiPropertyOptional({
    description: "Evaluatee whose collected sessions are listed; defaults to the authenticated user",
  })
  @IsOptional()
  @IsUUID()
  developerId?: string;

  @ApiPropertyOptional({ description: "Inclusive session start timestamp" })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startedAtFrom?: Date;

  @ApiPropertyOptional({ description: "Exclusive session start timestamp" })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startedAtTo?: Date;
}

export class DeveloperEvaluationSessionResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() developerId!: string;
  @ApiProperty() externalSessionId!: string;
  @ApiProperty() workspaceKey!: string;
  @ApiProperty() modelId!: string;
  @ApiProperty({ description: 'Transcript origin: "claude" / "codex" / "trae-memory"' }) transcriptSource!: string;
  @ApiProperty() turnCount!: number;
  @ApiProperty() messageCount!: number;
  @ApiProperty() toolCallCount!: number;
  @ApiPropertyOptional({ type: [String] }) toolNames?: string[] | null;
  @ApiPropertyOptional({ type: [String] }) touchedFiles?: string[] | null;
  @ApiPropertyOptional() durationMs?: number | null;
  @ApiProperty() startedAt!: Date;
  @ApiProperty() endedAt!: Date;
}

export class ListDeveloperEvaluationSessionsResponseDto extends CommonListResponseDto<DeveloperEvaluationSessionResponseDto> {
  @ApiProperty({ type: DeveloperEvaluationSessionResponseDto, isArray: true })
  declare records: DeveloperEvaluationSessionResponseDto[];
}

export class ListDeveloperEvaluationDeclaredDocumentsRequestDto extends CommonListRequestDto {
  @ApiPropertyOptional({
    description: "Evaluatee whose declared documents are listed; defaults to the authenticated user",
  })
  @IsOptional()
  @IsUUID()
  developerId?: string;

  @ApiPropertyOptional({ description: "Inclusive document capture timestamp" })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  capturedAtFrom?: Date;

  @ApiPropertyOptional({ description: "Exclusive document capture timestamp" })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  capturedAtTo?: Date;
}

/** Query part of `GET /developer-evaluation/evidence/documents/:id` (the path carries the document id). */
export class GetDeveloperEvaluationDeclaredDocumentRequestDto {
  @ApiPropertyOptional({
    description: "Evaluatee whose document is read; defaults to the authenticated user",
  })
  @IsOptional()
  @IsUUID()
  developerId?: string;
}

export class DeveloperEvaluationDeclaredDocumentResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() developerId!: string;
  @ApiProperty() workspaceKey!: string;
  @ApiProperty() title!: string;
  @ApiProperty() path!: string;
  @ApiPropertyOptional() description?: string | null;
  @ApiPropertyOptional({
    description:
      "Document content — present only on the single-document read (GET /developer-evaluation/evidence/documents/:id)",
  })
  content?: string;
  @ApiProperty() capturedAt!: Date;
  @ApiProperty() createdAt!: Date;
}

export class ListDeveloperEvaluationDeclaredDocumentsResponseDto extends CommonListResponseDto<DeveloperEvaluationDeclaredDocumentResponseDto> {
  @ApiProperty({ type: DeveloperEvaluationDeclaredDocumentResponseDto, isArray: true })
  declare records: DeveloperEvaluationDeclaredDocumentResponseDto[];
}

// --- Reported evidence ingest ------------------------------------------

/** Hard caps keep one ingest call bounded (evidence batches are small by design). */
export const MAX_WORKSPACES_PER_BATCH = 100;
export const MAX_SESSIONS_PER_BATCH = 50;
export const MAX_MESSAGES_PER_SESSION = 2000;
export const MAX_DOCUMENTS_PER_BATCH = 100;

/**
 * Transcript origins the installation agent knows how to read. "trae-memory" is
 * the IDE's own session summary (lower fidelity than a raw transcript) — the
 * distinction travels end to end so coverage can state it explicitly.
 */
export enum DeveloperEvaluationSessionSource {
  CLAUDE = "claude",
  CODEX = "codex",
  TRAE_MEMORY = "trae-memory",
}

/**
 * Session ingest payload roles — the installation agent normalizes provider-specific
 * roles into this small set so the transcript stays tool-agnostic.
 */
export enum DeveloperEvaluationMessageRole {
  USER = "user",
  ASSISTANT = "assistant",
  TOOL = "tool",
  SYSTEM = "system",
}

export class DeveloperEvaluationWorkspaceDto {
  @ApiProperty({ description: "IDE-side workspace identifier (stable across reports)" })
  @IsString()
  @IsNotEmpty()
  workspaceKey!: string;

  @ApiProperty({ description: "Absolute workspace root path" })
  @IsString()
  @IsNotEmpty()
  rootPath!: string;
}

export class CreateDeveloperEvaluationWorkspaceBatchRequestDto {
  @ApiProperty({ type: DeveloperEvaluationWorkspaceDto, isArray: true })
  @IsArray()
  @ArrayMaxSize(MAX_WORKSPACES_PER_BATCH)
  @ValidateNested({ each: true })
  @Type(() => DeveloperEvaluationWorkspaceDto)
  workspaces!: DeveloperEvaluationWorkspaceDto[];
}

export class DeveloperEvaluationSessionMessageDto {
  @ApiProperty({ description: "Monotonic sequence inside the session" })
  @IsNumber()
  seq!: number;

  @ApiProperty({
    description: 'Message role, e.g. "user" / "assistant" / "tool"',
    enum: DeveloperEvaluationMessageRole,
    enumName: "DeveloperEvaluationMessageRole",
  })
  @IsIn(Object.values(DeveloperEvaluationMessageRole))
  role!: DeveloperEvaluationMessageRole;

  @ApiProperty({ description: "Message content chunk (already redacted client-side)" })
  @IsString()
  content!: string;

  @ApiPropertyOptional({ description: "Tool name when this message is a tool call/result" })
  @IsOptional()
  @IsString()
  toolName?: string;

  @ApiPropertyOptional({ description: "Raw JSON of tool calls in this message" })
  @IsOptional()
  @IsString()
  toolCalls?: string;

  @ApiPropertyOptional({ description: "Token count reported by the IDE, when known" })
  @IsOptional()
  @IsNumber()
  tokenCount?: number;

  @ApiPropertyOptional({ description: "Message timestamp — defaults to the session start" })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  createdAt?: Date;
}

export class DeveloperEvaluationSessionDto {
  @ApiProperty() @IsString() @IsNotEmpty() workspaceKey!: string;
  @ApiProperty() @IsString() @IsNotEmpty() externalSessionId!: string;

  @ApiPropertyOptional({
    description: 'Transcript origin: "claude" / "codex" / "trae-memory" — defaults to "claude"',
    enum: DeveloperEvaluationSessionSource,
    enumName: "DeveloperEvaluationSessionSource",
  })
  @IsOptional()
  @IsEnum(DeveloperEvaluationSessionSource)
  transcriptSource?: DeveloperEvaluationSessionSource;

  @ApiPropertyOptional() @IsOptional() @IsString() modelId?: string;
  @ApiProperty() @IsNumber() turnCount!: number;
  @ApiProperty() @IsNumber() messageCount!: number;
  @ApiProperty() @IsNumber() toolCallCount!: number;

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  toolNames?: string[];

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  touchedFiles?: string[];

  @ApiPropertyOptional() @IsOptional() @IsNumber() durationMs?: number;
  @ApiProperty() @Type(() => Date) @IsDate() startedAt!: Date;
  @ApiProperty() @Type(() => Date) @IsDate() endedAt!: Date;

  @ApiProperty({ type: DeveloperEvaluationSessionMessageDto, isArray: true })
  @IsArray()
  @ArrayMaxSize(MAX_MESSAGES_PER_SESSION)
  @ValidateNested({ each: true })
  @Type(() => DeveloperEvaluationSessionMessageDto)
  messages!: DeveloperEvaluationSessionMessageDto[];
}

export class CreateDeveloperEvaluationSessionBatchRequestDto {
  @ApiProperty({ type: DeveloperEvaluationSessionDto, isArray: true })
  @IsArray()
  @ArrayMaxSize(MAX_SESSIONS_PER_BATCH)
  @ValidateNested({ each: true })
  @Type(() => DeveloperEvaluationSessionDto)
  sessions!: DeveloperEvaluationSessionDto[];
}

export class DeveloperEvaluationDeclaredDocumentDto {
  @ApiProperty() @IsString() @IsNotEmpty() workspaceKey!: string;
  @ApiProperty() @IsString() @IsNotEmpty() title!: string;
  @ApiProperty({ description: "Workspace-relative path — stable identity of the document" })
  @IsString()
  @IsNotEmpty()
  path!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() description?: string;
  @ApiProperty({ description: "Document content, already redacted client-side" })
  @IsString()
  content!: string;
  @ApiProperty() @Type(() => Date) @IsDate() capturedAt!: Date;
}

export class CreateDeveloperEvaluationDeclaredDocumentBatchRequestDto {
  @ApiProperty({ type: DeveloperEvaluationDeclaredDocumentDto, isArray: true })
  @IsArray()
  @ArrayMaxSize(MAX_DOCUMENTS_PER_BATCH)
  @ValidateNested({ each: true })
  @Type(() => DeveloperEvaluationDeclaredDocumentDto)
  documents!: DeveloperEvaluationDeclaredDocumentDto[];
}

// --- Installations -------------------------------------------------------

/** Installation enrollment (supervisor-side; carries the evaluatee the token reports for). */
export class CreateDeveloperEvaluationInstallationRequestDto {
  @ApiProperty({ description: 'Human-readable label, e.g. "worldzhy-macbook"' })
  @IsString()
  @IsNotEmpty()
  label!: string;

  @ApiProperty({ description: "Evaluatee userId the token is allowed to report for" })
  @IsUUID()
  @IsNotEmpty()
  developerId!: string;

  @ApiPropertyOptional({ description: "Host the installation agent runs on (informational)" })
  @IsOptional()
  @IsString()
  hostname?: string;
}

export class ListDeveloperEvaluationInstallationsRequestDto {
  @ApiPropertyOptional({ description: "Filter by evaluatee userId" })
  @IsOptional()
  @IsUUID()
  developerId?: string;
}

export class DeveloperEvaluationInstallationResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() label!: string;
  @ApiProperty() developerId!: string;
  @ApiPropertyOptional() hostname?: string | null;
  @ApiPropertyOptional() firstSeenAt?: Date | null;
  @ApiPropertyOptional() lastSeenAt?: Date | null;
  @ApiPropertyOptional() revokedAt?: Date | null;
  @ApiProperty() online!: boolean;
  @ApiProperty() createdAt!: Date;
}

/**
 * Installation credential returned exactly once, by creation or token rotation.
 * Installation rows only keep a hash, so this is the only time the plaintext
 * token is available; GET / List responses never carry it.
 */
export class DeveloperEvaluationInstallationCredentialResponseDto extends DeveloperEvaluationInstallationResponseDto {
  @ApiProperty({ description: "Plaintext token — shown once" })
  token!: string;
}

// --- Evaluation runs, results and subjects (skeleton shapes) -------------

/**
 * Request to open an on-demand evaluation run (ADR-087). The server derives
 * the latest complete calendar window and newest published Rubric at admission.
 */
export class DispatchDeveloperEvaluationRunRequestDto {
  @ApiProperty({ description: "Member (user id) to evaluate; the work subject is registered lazily" })
  @IsUUID()
  developerId!: string;

  @ApiPropertyOptional({
    type: Object,
    description: "Opaque per-run config (ADR-023), e.g. { modelScope } for multi-model runs",
  })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

/** Minimal acknowledgement of a fire-and-forget run trigger (HTTP 202). */
export class DeveloperEvaluationRunAcceptedResponseDto {
  @ApiProperty({ description: "The run was dispatched; poll the run list for its row" })
  accepted!: boolean;

  @ApiProperty({ description: "The run id for direct polling" })
  runId!: string;
}

export class ListDeveloperEvaluationRunsRequestDto extends CommonListRequestDto {
  @ApiPropertyOptional({ description: "Restrict to one subject; omitted lists every run of the kind (newest first)" })
  @IsOptional()
  @IsUUID()
  subjectId?: string;

  @ApiPropertyOptional({ description: "Restrict to one criteria version" })
  @IsOptional()
  @IsUUID()
  ruleSetVersionId?: string;
}

/** Mirrors the skeleton's EvaluationRun row. */
export class DeveloperEvaluationRunResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() subjectId!: string;
  @ApiProperty() ruleSetVersionId!: string;
  @ApiProperty({ enum: EvaluationRunStatus }) status!: EvaluationRunStatus;
  @ApiPropertyOptional({ type: String }) requestedBy?: string | null;
  @ApiPropertyOptional({ type: Object }) judgmentConfig?: object | null;
  @ApiPropertyOptional({ description: "Failure reason when status is FAILED", type: String })
  failureReason?: string | null;
  @ApiPropertyOptional({ type: Date }) startedAt?: Date | null;
  @ApiPropertyOptional({ type: Date }) finishedAt?: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class ListDeveloperEvaluationRunsResponseDto extends CommonListResponseDto<DeveloperEvaluationRunResponseDto> {
  @ApiProperty({ type: DeveloperEvaluationRunResponseDto, isArray: true })
  declare records: DeveloperEvaluationRunResponseDto[];
}

export class ListDeveloperEvaluationResultsRequestDto extends CommonListRequestDto {
  @ApiProperty({ description: "Subject whose results are listed (newest first)" })
  @IsUUID()
  subjectId!: string;

  @ApiPropertyOptional({ description: "Restrict to one criteria version" })
  @IsOptional()
  @IsUUID()
  ruleSetVersionId?: string;
}

/** Mirrors the skeleton's EvaluationResult read shape (manifest excluded). */
export class DeveloperEvaluationResultResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() runId!: string;
  @ApiProperty() subjectId!: string;
  @ApiProperty() ruleSetVersionId!: string;
  @ApiProperty({ description: "SHA-256 over the archived evidence manifest" }) manifestHash!: string;
  @ApiProperty({ type: Object, description: "{ evaluated, declaredUnlinked, skipped } coverage buckets" })
  coverageStats!: object;
  @ApiProperty({ type: Object, isArray: true, description: "Scored verdicts by criterionKey" })
  verdicts!: object[];
  @ApiPropertyOptional() summary?: string | null;
  @ApiPropertyOptional({
    type: Object,
    description: "Judgment execution facts: model, scope, promptVersion, tokenUsage",
  })
  metadata?: object | null;
  @ApiPropertyOptional({
    enum: EvaluationResultReviewStatus,
    description: "Supervisor verdict on the archived conclusion (ADR-031)",
  })
  reviewStatus?: EvaluationResultReviewStatus | null;
  @ApiPropertyOptional({ type: Date, description: "When the review was recorded" })
  reviewedAt?: Date | null;
  @ApiPropertyOptional({ type: String, description: "Reviewer's note; cleared when a re-review omits it" })
  reviewNote?: string | null;
  @ApiProperty() createdAt!: Date;
}

export class ListDeveloperEvaluationResultsResponseDto extends CommonListResponseDto<DeveloperEvaluationResultResponseDto> {
  @ApiProperty({ type: DeveloperEvaluationResultResponseDto, isArray: true })
  declare records: DeveloperEvaluationResultResponseDto[];
}

export class CreateDeveloperEvaluationSubjectRequestDto {
  @ApiProperty({ description: "Member (user id) to register without starting an evaluation" })
  @IsUUID()
  developerId!: string;
}

export class ListDeveloperEvaluationSubjectsRequestDto extends CommonListRequestDto {
  @ApiPropertyOptional({
    description: "Restrict to one subject's stable natural key; omitted lists every work subject",
  })
  @IsOptional()
  @IsString()
  subjectKey?: string;
}

/** Mirrors the skeleton's EvaluationSubject row (kind is always "developer" here). */
export class DeveloperEvaluationSubjectResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Owning feature key — always "developer-evaluation" in this directory' })
  subjectType!: string;
  @ApiProperty() kind!: string;
  @ApiProperty() subjectKey!: string;
  @ApiProperty() displayName!: string;
  @ApiPropertyOptional({ type: Object }) metadata?: object | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class ListDeveloperEvaluationSubjectsResponseDto extends CommonListResponseDto<DeveloperEvaluationSubjectResponseDto> {
  @ApiProperty({ type: DeveloperEvaluationSubjectResponseDto, isArray: true })
  declare records: DeveloperEvaluationSubjectResponseDto[];
}
