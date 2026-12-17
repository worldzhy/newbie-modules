import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { EvaluationFindingSeverity, EvaluationFindingStatus, EvaluationRunStatus } from "@generated/prisma/client";
import { CommonListRequestDto, CommonListResponseDto } from "@devbie/newbie/common.dto";
import { EVALUATION_SUBJECT_CODE_PATTERN } from "@modules/evaluation/ports/evaluation.contracts";

import {
  PENETRATION_TESTING_ENVIRONMENTS,
  PENETRATION_TESTING_EXECUTION_OUTCOMES,
  PENETRATION_TESTING_LEVELS,
  PENETRATION_TESTING_PATH_ROLES,
  PENETRATION_TESTING_TEST_OBJECT_KINDS,
  PENETRATION_TESTING_VERIFICATION_METHODS,
  type PenetrationTestingEnvironment,
  type PenetrationTestingExecutionOutcome,
  type PenetrationTestingLevel,
  type PenetrationTestingTestObjectKind,
} from "./penetration-testing.constants";

const MAX_DECLARED_PORTS = 64;

// --- Path params ---------------------------------------------------------

export class PenetrationTestingTargetParamsDto {
  @ApiProperty({ type: String, format: "uuid" })
  @IsUUID()
  subjectId!: string;
}

export class PenetrationTestingTestObjectParamsDto {
  @ApiProperty({ type: String, format: "uuid" })
  @IsUUID()
  id!: string;
}

export class PenetrationTestingRunParamsDto {
  @ApiProperty({ type: String, format: "uuid" })
  @IsUUID()
  runId!: string;
}

// --- Targets -------------------------------------------------------------

/**
 * Register (or refresh) one web target. Origin carries only scheme/host/port;
 * path-level scope belongs to `targetPaths`, keyed by a declared role.
 */
export class CreatePenetrationTestingTargetRequestDto {
  @ApiProperty({ description: "Origin the target is identified by, e.g. https://staging.example.com" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  origin!: string;

  @ApiPropertyOptional({ description: "Label shown in the console; defaults to the normalized origin" })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  label?: string;

  @ApiPropertyOptional({
    description:
      'Human-reference code prefixed to this target finding numbers (ADR-081), 2-4 characters of A-Z or 0-9, e.g. "XYZ" for XYZ-2. Globally unique; omit to leave it unassigned.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  @Matches(EVALUATION_SUBJECT_CODE_PATTERN, {
    message: "code must be 2-4 characters of A-Z or 0-9 (example: XYZ)",
  })
  code?: string;

  @ApiProperty({ enum: PENETRATION_TESTING_ENVIRONMENTS, description: "L4 is admitted only in NON_PRODUCTION" })
  @Type(() => String)
  @IsIn(PENETRATION_TESTING_ENVIRONMENTS)
  environment!: PenetrationTestingEnvironment;

  @ApiPropertyOptional({
    type: Number,
    isArray: true,
    description: "Declared ports; empty means the scheme default",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_DECLARED_PORTS)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(65_535, { each: true })
  declaredPorts?: number[];

  @ApiPropertyOptional({
    type: Object,
    example: { entry: "/", "api.session": "/api/me" },
    description: `Path role → absolute path; roles: ${PENETRATION_TESTING_PATH_ROLES.join(", ")}`,
  })
  @IsOptional()
  @IsObject()
  targetPaths?: Record<string, string>;
}

/** Patch the declared material of an existing target; omitted fields keep their value. */
export class UpdatePenetrationTestingTargetRequestDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  label?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "Human-reference code prefixed to finding numbers (ADR-081), 2-4 characters of A-Z or 0-9; null or empty clears it. A code another subject holds is a 409.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  code?: string | null;

  @ApiPropertyOptional({ enum: PENETRATION_TESTING_ENVIRONMENTS })
  @IsOptional()
  @Type(() => String)
  @IsIn(PENETRATION_TESTING_ENVIRONMENTS)
  environment?: PenetrationTestingEnvironment;

  @ApiPropertyOptional({ type: Number, isArray: true, description: "Replaces the declared port set when present" })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_DECLARED_PORTS)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(65_535, { each: true })
  declaredPorts?: number[];

  @ApiPropertyOptional({
    type: Object,
    description: "Replaces the path role map when present; omitted roles are dropped",
  })
  @IsOptional()
  @IsObject()
  targetPaths?: Record<string, string>;
}

export class UpdatePenetrationTestingVerificationBypassRequestDto {
  @ApiProperty({ description: "When true, runs are admitted without VERIFIED ownership proof (ADR-083)" })
  @IsBoolean()
  skipVerification!: boolean;
}

export class ListPenetrationTestingTargetsRequestDto {
  @ApiPropertyOptional({ enum: PENETRATION_TESTING_ENVIRONMENTS })
  @IsOptional()
  @Type(() => String)
  @IsIn(PENETRATION_TESTING_ENVIRONMENTS)
  environment?: PenetrationTestingEnvironment;

  @ApiPropertyOptional({ description: "Filter by ownership-verification status" })
  @IsOptional()
  @IsString()
  verificationStatus?: string;

  @ApiPropertyOptional({ description: "Filter by the active flag" })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  isActive?: boolean;
}

export class PenetrationTestingTargetRegistrationResponseDto {
  @ApiProperty() subjectId!: string;
  @ApiProperty() targetId!: string;
  @ApiProperty() origin!: string;
  @ApiProperty({ enum: PENETRATION_TESTING_ENVIRONMENTS }) environment!: PenetrationTestingEnvironment;
  @ApiProperty({ description: "PENDING | VERIFIED | FAILED | REVOKED" }) verificationStatus!: string;
  @ApiProperty({ description: "Publish this token to prove ownership; it is never returned by reads" })
  verificationToken!: string;
}

export class PenetrationTestingTargetMaterialResponseDto {
  @ApiProperty() subjectId!: string;
  @ApiProperty() origin!: string;
  @ApiProperty() label!: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "Human-reference code prefixed to this target's finding numbers; null when unassigned",
  })
  code?: string | null;
  @ApiProperty({ enum: PENETRATION_TESTING_ENVIRONMENTS }) environment!: PenetrationTestingEnvironment;
  @ApiProperty({ type: Number, isArray: true }) ports!: number[];
  @ApiProperty({ type: Object }) targetPaths!: Record<string, string>;
  @ApiProperty({ description: "PENDING | VERIFIED | FAILED | REVOKED" }) verificationStatus!: string;
  @ApiPropertyOptional({ enum: PENETRATION_TESTING_VERIFICATION_METHODS, nullable: true })
  verificationMethod?: string | null;
  @ApiProperty() verificationFailureCount!: number;
  @ApiPropertyOptional({ type: Date, nullable: true }) verifiedAt?: Date | null;
  @ApiPropertyOptional({ type: Date, nullable: true }) lastVerifiedAt?: Date | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ description: "When true, runs are admitted without VERIFIED ownership proof (ADR-083)" })
  skipVerification!: boolean;
}

export class PenetrationTestingTargetListResponseDto {
  @ApiProperty({ type: PenetrationTestingTargetMaterialResponseDto, isArray: true })
  targets!: PenetrationTestingTargetMaterialResponseDto[];
}

export class PenetrationTestingVerificationChallengeResponseDto {
  @ApiProperty() subjectId!: string;
  @ApiProperty() origin!: string;
  @ApiProperty({ description: "Publish exactly this value at either placement" }) verificationToken!: string;
  @ApiProperty({ type: Object, description: "{ name, value } for the DNS TXT record" })
  dnsTxt!: { name: string; value: string };
  @ApiProperty({ type: Object, description: "{ url, body } for the well-known file" })
  wellKnown!: { url: string; body: string };
}

export class PenetrationTestingVerificationCheckResponseDto {
  @ApiProperty() subjectId!: string;
  @ApiProperty() origin!: string;
  @ApiProperty({ description: "PENDING | VERIFIED | FAILED | REVOKED" }) status!: string;
  @ApiPropertyOptional({ type: Date, nullable: true }) verifiedAt?: Date | null;
  @ApiPropertyOptional({ type: Date, nullable: true }) lastVerifiedAt?: Date | null;
  @ApiProperty() consecutiveFailures!: number;
}

// --- Current configurations ----------------------------------------------

/**
 * Daily window an L4 action may run in. `startTime`/`endTime` are wall-clock
 * `HH:mm` values inside `timezone`; an end at or before the start crosses
 * midnight, so the window repeats every day without being re-saved.
 */
export class PenetrationTestingMaintenanceWindowDto {
  @ApiProperty({ example: "02:00", description: "Daily window start as HH:mm in the declared timezone" })
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: "startTime must be HH:mm" })
  startTime!: string;

  @ApiProperty({ example: "04:00", description: "Daily window end as HH:mm; must differ from startTime" })
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: "endTime must be HH:mm" })
  endTime!: string;

  @ApiProperty({ example: "Asia/Shanghai", description: "IANA time zone identifier" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  timezone!: string;
}

/** Replace the target's execution scope; every level shares the CIDR list. */
export class SavePenetrationTestingScopeRequestDto {
  @ApiProperty({
    type: String,
    isArray: true,
    description: "Allowed target ranges for all levels; empty means public addresses only",
  })
  @IsArray()
  @IsString({ each: true })
  allowedCidrs!: string[];

  @ApiPropertyOptional({ type: PenetrationTestingMaintenanceWindowDto, description: "L4 only" })
  @IsOptional()
  @ValidateNested()
  @Type(() => PenetrationTestingMaintenanceWindowDto)
  maintenanceWindow?: PenetrationTestingMaintenanceWindowDto;
}

export class PenetrationTestingScopeResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() subjectId!: string;
  @ApiProperty({ type: String, isArray: true, description: "Allowed ranges shared by every level" })
  allowedCidrs!: string[];
  @ApiPropertyOptional({ type: PenetrationTestingMaintenanceWindowDto, nullable: true, description: "L4 only" })
  maintenanceWindow?: PenetrationTestingMaintenanceWindowDto | null;
  @ApiProperty({ type: Date }) updatedAt!: Date;
}

export class PenetrationTestingLevelReadinessResponseDto {
  @ApiProperty({ enum: PENETRATION_TESTING_LEVELS }) level!: PenetrationTestingLevel;
  @ApiProperty({ description: "Whether this level could dispatch a run right now" }) isReady!: boolean;
  @ApiPropertyOptional({ type: String, description: "Gate reason when the level cannot dispatch", nullable: true })
  issue?: string | null;
}

export class PenetrationTestingConfigurationResponseDto {
  @ApiProperty({
    type: PenetrationTestingScopeResponseDto,
    nullable: true,
    description: "Null until the scope is saved",
  })
  configuration!: PenetrationTestingScopeResponseDto | null;

  @ApiProperty({ type: PenetrationTestingLevelReadinessResponseDto, isArray: true })
  levels!: PenetrationTestingLevelReadinessResponseDto[];
}

// --- L4 test objects -----------------------------------------------------

export class CreatePenetrationTestingTestObjectRequestDto {
  @ApiProperty({ type: String, format: "uuid" })
  @IsUUID()
  subjectId!: string;

  @ApiProperty({ enum: PENETRATION_TESTING_TEST_OBJECT_KINDS })
  @Type(() => String)
  @IsIn(PENETRATION_TESTING_TEST_OBJECT_KINDS)
  kind!: PenetrationTestingTestObjectKind;

  @ApiProperty({ type: Object, description: 'Playbook scope, e.g. { table: "orders", id: "..." }' })
  @IsObject()
  locator!: Record<string, unknown>;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  cleanupLocator?: Record<string, unknown>;

  @ApiProperty({ description: "Must be true before the object can be used by L4" })
  @IsBoolean()
  disposable!: boolean;

  @ApiProperty({ type: Date })
  @Type(() => Date)
  @IsDate()
  expiresAt!: Date;
}

export class ListPenetrationTestingTestObjectsRequestDto {
  @ApiProperty({ type: String, format: "uuid" })
  @IsUUID()
  subjectId!: string;
}

export class PenetrationTestingTestObjectResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() subjectId!: string;
  @ApiProperty({ enum: PENETRATION_TESTING_TEST_OBJECT_KINDS }) kind!: PenetrationTestingTestObjectKind;
  @ApiProperty({ type: Object }) locator!: Record<string, unknown>;
  @ApiPropertyOptional({ type: Object, nullable: true }) cleanupLocator?: Record<string, unknown> | null;
  @ApiProperty() disposable!: boolean;
  @ApiProperty({ description: "Audit-only actor id" }) createdBy!: string;
  @ApiProperty({ type: Date }) expiresAt!: Date;
}

export class PenetrationTestingTestObjectListResponseDto {
  @ApiProperty({ type: PenetrationTestingTestObjectResponseDto, isArray: true })
  testObjects!: PenetrationTestingTestObjectResponseDto[];
}

// --- Playbooks -----------------------------------------------------------

export class PenetrationTestingPlaybookResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() version!: string;
  @ApiProperty() attackClass!: string;
  @ApiProperty({ enum: PENETRATION_TESTING_TEST_OBJECT_KINDS }) testObjectKind!: PenetrationTestingTestObjectKind;
  @ApiProperty() description!: string;
}

export class PenetrationTestingPlaybookListResponseDto {
  @ApiProperty({ type: PenetrationTestingPlaybookResponseDto, isArray: true })
  playbooks!: PenetrationTestingPlaybookResponseDto[];
}

// --- Runs ----------------------------------------------------------------

/**
 * Dispatch one run from the target's saved execution scope plus the inputs of
 * this level: L3 names the finding and attack class to prove, L4 names the
 * playbook and disposable object to destroy (ADR-082).
 */
export class StartPenetrationTestingRunRequestDto {
  @ApiProperty({ type: String, format: "uuid" })
  @IsUUID()
  subjectId!: string;

  @ApiProperty({ enum: PENETRATION_TESTING_LEVELS })
  @Type(() => String)
  @IsIn(PENETRATION_TESTING_LEVELS)
  level!: PenetrationTestingLevel;

  @ApiPropertyOptional({ type: String, format: "uuid", description: "L3 only: the finding to verify on this subject" })
  @IsOptional()
  @IsUUID()
  findingId?: string;

  @ApiPropertyOptional({ description: "L3 only: attack class from the playbook catalogue" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  attackClass?: string;

  @ApiPropertyOptional({ description: "L4 only: fixed playbook id" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  playbookId?: string;

  @ApiPropertyOptional({ type: String, format: "uuid", description: "L4 only: disposable object to destroy" })
  @IsOptional()
  @IsUUID()
  testObjectId?: string;
}

export class PenetrationTestingRunAcceptedResponseDto {
  @ApiProperty({ description: "The dispatched run; poll the run list for its row" })
  runId!: string;
}

export class ListPenetrationTestingRunsRequestDto extends CommonListRequestDto {
  @ApiPropertyOptional({ type: String, format: "uuid" })
  @IsOptional()
  @IsUUID()
  subjectId?: string;

  @ApiPropertyOptional({ enum: EvaluationRunStatus })
  @IsOptional()
  @IsIn(Object.values(EvaluationRunStatus))
  @IsEnum(EvaluationRunStatus)
  status?: EvaluationRunStatus;
}

export class PenetrationTestingRunResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() subjectId!: string;
  @ApiProperty() ruleSetVersionId!: string;
  @ApiProperty({ description: 'Evaluation key of the run, e.g. "attack-surface"' }) standardKey!: string;
  @ApiProperty({ description: 'Criteria version label of the run, e.g. "v1"' }) ruleSetVersion!: string;
  @ApiProperty({ enum: EvaluationRunStatus }) status!: EvaluationRunStatus;
  @ApiPropertyOptional({ type: String, nullable: true }) requestedBy?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) configurationId?: string | null;
  @ApiPropertyOptional({ type: Object, nullable: true }) configurationSnapshot?: object | null;
  @ApiPropertyOptional({ type: String, nullable: true }) failureReason?: string | null;
  @ApiPropertyOptional({ type: Date, nullable: true }) startedAt?: Date | null;
  @ApiPropertyOptional({ type: Date, nullable: true }) finishedAt?: Date | null;
  @ApiPropertyOptional({ type: Date, nullable: true }) createdAt?: Date | null;
}

export class ListPenetrationTestingRunsResponseDto extends CommonListResponseDto<PenetrationTestingRunResponseDto> {
  @ApiProperty({ type: PenetrationTestingRunResponseDto, isArray: true })
  declare records: PenetrationTestingRunResponseDto[];
}

// --- Findings / results (skeleton read models) ---------------------------

/**
 * Findings are shared with the other evaluation features, so a read must be
 * anchored on one subject: an unanchored list would mix this feature's findings
 * with security-evaluation's.
 */
export class ListPenetrationTestingFindingsRequestDto extends CommonListRequestDto {
  @ApiProperty({ type: String, format: "uuid" })
  @IsUUID()
  subjectId!: string;

  @ApiPropertyOptional({ description: 'Restrict to one key, e.g. "vulnerability-scan"' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  standardKey?: string;

  @ApiPropertyOptional({ enum: EvaluationFindingStatus })
  @IsOptional()
  @IsIn(Object.values(EvaluationFindingStatus))
  @IsEnum(EvaluationFindingStatus)
  status?: EvaluationFindingStatus;

  @ApiPropertyOptional({ enum: EvaluationFindingSeverity })
  @IsOptional()
  @IsIn(Object.values(EvaluationFindingSeverity))
  @IsEnum(EvaluationFindingSeverity)
  severity?: EvaluationFindingSeverity;
}

export class PenetrationTestingFindingResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() subjectId!: string;
  @ApiProperty({
    description: "Per-subject running number of this finding (ADR-081); the client renders it as CODE-sequence",
  })
  sequence!: number;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "Code of the subject this finding belongs to; null when it is unassigned, so the UI shows the sequence alone",
  })
  subjectCode?: string | null;
  @ApiProperty() standardKey!: string;
  @ApiProperty() fingerprint!: string;
  @ApiProperty() criterionKey!: string;
  @ApiProperty({ enum: EvaluationFindingSeverity }) severity!: EvaluationFindingSeverity;
  @ApiProperty({ enum: EvaluationFindingStatus }) status!: EvaluationFindingStatus;
  @ApiProperty() title!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) description?: string | null;
  @ApiPropertyOptional({ type: Object, nullable: true }) metadata?: object | null;
  @ApiPropertyOptional({ type: String, nullable: true }) firstSeenRunId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) lastSeenRunId?: string | null;
  @ApiProperty({ type: Date }) firstSeenAt!: Date;
  @ApiProperty({ type: Date }) lastSeenAt!: Date;
  @ApiPropertyOptional({ type: Date, nullable: true }) resolvedAt?: Date | null;
}

export class ListPenetrationTestingFindingsResponseDto extends CommonListResponseDto<PenetrationTestingFindingResponseDto> {
  @ApiProperty({ type: PenetrationTestingFindingResponseDto, isArray: true })
  declare records: PenetrationTestingFindingResponseDto[];
}

export class ListPenetrationTestingResultsRequestDto extends CommonListRequestDto {
  @ApiProperty({ type: String, format: "uuid" })
  @IsUUID()
  subjectId!: string;

  @ApiPropertyOptional({ type: String, format: "uuid" })
  @IsOptional()
  @IsUUID()
  ruleSetVersionId?: string;
}

export class PenetrationTestingResultResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() runId!: string;
  @ApiProperty() subjectId!: string;
  @ApiProperty() ruleSetVersionId!: string;
  @ApiProperty({ type: Object }) coverageStats!: object;
  @ApiProperty({ type: Object, isArray: true }) verdicts!: object[];
  @ApiPropertyOptional({ type: String, nullable: true }) summary?: string | null;
  @ApiPropertyOptional({ type: Object, nullable: true }) metadata?: object | null;
  @ApiProperty() manifestHash!: string;
  @ApiProperty({ type: Date }) createdAt!: Date;
}

export class ListPenetrationTestingResultsResponseDto extends CommonListResponseDto<PenetrationTestingResultResponseDto> {
  @ApiProperty({ type: PenetrationTestingResultResponseDto, isArray: true })
  declare records: PenetrationTestingResultResponseDto[];
}

// --- Executions (audit trail, ADR-075 §3) --------------------------------

export class PenetrationTestingExecutionParamsDto {
  @ApiProperty({ description: "The execution's auditId (correlation id)", type: String })
  @IsString()
  @IsNotEmpty()
  auditId!: string;
}

export class ListPenetrationTestingExecutionsRequestDto extends CommonListRequestDto {
  @ApiPropertyOptional({ type: String, format: "uuid", description: "Anchor on one subject" })
  @IsOptional()
  @IsUUID()
  subjectId?: string;

  @ApiPropertyOptional({ type: String, format: "uuid", description: "Filter to one skeleton run" })
  @IsOptional()
  @IsUUID()
  runId?: string;

  @ApiPropertyOptional({ enum: PENETRATION_TESTING_LEVELS })
  @IsOptional()
  @Type(() => String)
  @IsIn(PENETRATION_TESTING_LEVELS)
  level?: PenetrationTestingLevel;

  @ApiPropertyOptional({ enum: PENETRATION_TESTING_EXECUTION_OUTCOMES })
  @IsOptional()
  @Type(() => String)
  @IsIn(PENETRATION_TESTING_EXECUTION_OUTCOMES)
  outcome?: PenetrationTestingExecutionOutcome;
}

export class PenetrationTestingExecutionResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ description: "Correlation id matching the run's judgmentConfig.auditId" }) auditId!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) runId?: string | null;
  @ApiProperty() subjectId!: string;
  @ApiProperty({ enum: PENETRATION_TESTING_LEVELS }) level!: PenetrationTestingLevel;
  @ApiProperty() standardKey!: string;
  @ApiProperty() configurationId!: string;
  @ApiProperty({ type: Object, description: "Addresses the execution declared it would touch" }) snapshot!: object;
  @ApiProperty() outcome!: string;
  @ApiProperty() requestCount!: number;
  @ApiProperty({ type: Date }) startedAt!: Date;
  @ApiPropertyOptional({ type: Date, nullable: true }) finishedAt?: Date | null;
  @ApiPropertyOptional({ type: Date, nullable: true }) killedAt?: Date | null;
  @ApiPropertyOptional({ type: String, nullable: true }) killReason?: string | null;
}

export class ListPenetrationTestingExecutionsResponseDto extends CommonListResponseDto<PenetrationTestingExecutionResponseDto> {
  @ApiProperty({ type: PenetrationTestingExecutionResponseDto, isArray: true })
  declare records: PenetrationTestingExecutionResponseDto[];
}

// --- Run stop ------------------------------------------------------------

export class StopPenetrationTestingRunRequestDto {
  @ApiPropertyOptional({ description: "Why the run is being stopped; stored on the run row's failureReason" })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
