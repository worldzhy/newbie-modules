import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsDateString,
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
  Validate,
  ValidateNested,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from "class-validator";
import { Type } from "class-transformer";
import { CommonListRequestDto, CommonListResponseDto } from "@devbie/newbie/common.dto";

/** Allowed values for the sort direction, shared by both log list queries. */
const SORT_ORDERS = ["asc", "desc"] as const;

/**
 * Maximum number of events accepted per array in a single ingest batch.
 * Beyond this the client must split the batch; the server responds 413.
 */
export const INGEST_BATCH_LIMIT = 500;

/**
 * One HTTP request metric reported by a backend application's monitor probe.
 * Deployment dimensions (env/instanceId/appVersion) are batch-level fields,
 * they are intentionally not accepted per row.
 */
export class BackendMonitorRequestEventDto {
  @ApiProperty({
    description: "Client-generated correlation id, shared with matching error events",
    maxLength: 128,
  })
  @IsNotEmpty()
  @IsString()
  @MaxLength(128)
  requestId!: string;

  @ApiPropertyOptional({
    description: "Route template, e.g. /users/:id; empty when no route matched",
    maxLength: 512,
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  route?: string;

  @ApiProperty({
    description: "Pathname without query string",
    example: "/api/users",
  })
  @IsNotEmpty()
  @IsString()
  @MaxLength(2048)
  path!: string;

  @ApiProperty({ description: "HTTP method in upper-case", example: "GET" })
  @IsNotEmpty()
  @IsString()
  @MaxLength(10)
  method!: string;

  @ApiProperty({ description: "HTTP response status code", example: 200 })
  @IsInt()
  @Min(100)
  @Max(599)
  statusCode!: number;

  @ApiProperty({
    description: "ISO 8601 timestamp of request arrival",
    example: "2026-09-26T08:00:00.000Z",
  })
  @IsNotEmpty()
  @IsDateString()
  requestAt!: string;

  @ApiProperty({
    description: "ISO 8601 timestamp of response completion",
    example: "2026-09-26T08:00:00.123Z",
  })
  @IsNotEmpty()
  @IsDateString()
  responseAt!: string;

  @ApiPropertyOptional({ description: "Client IP address" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ip?: string;

  @ApiPropertyOptional({ description: "Raw User-Agent header" })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  userAgent?: string;
}

/**
 * One unhandled error/exception reported by a backend application's probe.
 * requestId links it to the request row when the error happened during a
 * request; it is empty for process-level errors (unhandledRejection etc.).
 */
export class BackendMonitorErrorEventDto {
  @ApiPropertyOptional({
    description: "Correlation id of the enclosing request, if any",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  requestId?: string;

  @ApiProperty({ description: "Error type / class name", example: "TypeError" })
  @IsNotEmpty()
  @IsString()
  @MaxLength(200)
  type!: string;

  @ApiProperty({ description: "Error message" })
  @IsNotEmpty()
  @IsString()
  @MaxLength(4096)
  message!: string;

  @ApiPropertyOptional({ description: "Serialized Error.cause chain (Type: message <- ...)" })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  cause?: string;

  @ApiPropertyOptional({ description: "Full stack trace" })
  @IsOptional()
  @IsString()
  @MaxLength(16000)
  stack?: string;

  @ApiPropertyOptional({
    description: "Route template where the error occurred",
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  route?: string;

  @ApiPropertyOptional({ description: "Pathname without query string" })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  path?: string;

  @ApiPropertyOptional({ description: "HTTP method in upper-case" })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  method?: string;

  @ApiPropertyOptional({
    description: "HTTP status code, 0 when not applicable",
    example: 500,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(599)
  statusCode?: number;

  @ApiPropertyOptional({ description: "Client IP address" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ip?: string;

  @ApiPropertyOptional({ description: "Raw User-Agent header" })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  userAgent?: string;

  @ApiProperty({ description: "ISO 8601 timestamp of when the error occurred" })
  @IsNotEmpty()
  @IsDateString()
  occurredAt!: string;
}

/** Severity vocabulary for concern events, aligned with the alert domain (ADR-062). */
const CONCERN_SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
const CONCERN_STATES = ["firing", "resolved"] as const;
const CONCERN_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
/** Serialized byte budget of the shallow concern data object. */
const CONCERN_DATA_MAX_BYTES = 8192;

/**
 * Validates the shallow `data` object of a concern event: plain object with
 * string / number / boolean / null values, JSON form within the byte budget.
 */
@ValidatorConstraint({ name: "isConcernData", async: false })
class IsConcernDataConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return false;
    }
    for (const item of Object.values(value as Record<string, unknown>)) {
      const scalar = item === null || typeof item === "string" || typeof item === "number" || typeof item === "boolean";
      if (!scalar) {
        return false;
      }
    }
    return Buffer.byteLength(JSON.stringify(value), "utf8") <= CONCERN_DATA_MAX_BYTES;
  }

  defaultMessage(): string {
    return `data must be a shallow object of string/number/boolean/null values serialized within ${CONCERN_DATA_MAX_BYTES} bytes`;
  }
}

/**
 * One business concern event reported by the SDK (`reportConcern` /
 * `resolveConcern`, ADR-101/102). The module stores the event in ClickHouse
 * `backend_monitor_concern_events`; host consumers project catalog rows and
 * alert lifecycles from the table.
 */
export class BackendMonitorConcernEventDto {
  @ApiProperty({
    description: "Concern key, convention <domain>.<event>",
    example: "order.payment.failed",
    maxLength: 200,
  })
  @IsNotEmpty()
  @IsString()
  @MaxLength(200)
  @Matches(CONCERN_KEY_PATTERN, {
    message:
      "key must start with a lowercase letter or digit and contain only lowercase letters, digits, '.', '_' or '-'",
  })
  key!: string;

  @ApiPropertyOptional({
    enum: CONCERN_STATES,
    description: "Lifecycle state; defaults to firing",
  })
  @IsOptional()
  @IsString()
  @IsIn(CONCERN_STATES as unknown as string[])
  state?: "firing" | "resolved";

  @ApiPropertyOptional({ enum: CONCERN_SEVERITIES, description: "Severity level; defaults to medium" })
  @IsOptional()
  @IsString()
  @IsIn(CONCERN_SEVERITIES as unknown as string[])
  severity?: string;

  @ApiPropertyOptional({ description: "Optional human-readable explanation", maxLength: 4096 })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  message?: string;

  @ApiPropertyOptional({
    type: Object,
    description: `Shallow key/value data (string/number/boolean/null, max ${CONCERN_DATA_MAX_BYTES} JSON bytes)`,
  })
  @IsOptional()
  @IsObject()
  @Validate(IsConcernDataConstraint)
  data?: Record<string, string | number | boolean | null>;
}

/**
 * Batched ingestion payload. Deployment dimensions are set once for the whole
 * batch (a single process reports one env/version/instance) and copied onto
 * every stored row by the server.
 */
export class CreateBackendMonitorIngestDto {
  @ApiPropertyOptional({
    description: "Deployment environment, e.g. production / staging",
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  env?: string;

  @ApiPropertyOptional({
    description: "Reporting instance id (hostname / pod name)",
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  instanceId?: string;

  @ApiPropertyOptional({ description: "Application version", maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  appVersion?: string;

  @ApiPropertyOptional({
    description: "Reporter family label (refreshes the installation runtime fact), e.g. newbie",
    maxLength: 32,
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  runtime?: string;

  @ApiPropertyOptional({
    description: "Collector self-observability: events dropped by the bounded queue since the reporter started",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  droppedEvents?: number;

  @ApiPropertyOptional({
    description: "Collector self-observability: batches abandoned after transport failures since the reporter started",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  failedBatches?: number;

  @ApiPropertyOptional({
    type: BackendMonitorRequestEventDto,
    description: `Request metric events (max ${INGEST_BATCH_LIMIT})`,
    isArray: true,
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BackendMonitorRequestEventDto)
  requests?: BackendMonitorRequestEventDto[];

  @ApiPropertyOptional({
    type: BackendMonitorErrorEventDto,
    description: `Error events (max ${INGEST_BATCH_LIMIT})`,
    isArray: true,
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BackendMonitorErrorEventDto)
  errors?: BackendMonitorErrorEventDto[];

  @ApiPropertyOptional({
    type: BackendMonitorConcernEventDto,
    description: `Business concern events (max ${INGEST_BATCH_LIMIT})`,
    isArray: true,
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BackendMonitorConcernEventDto)
  concerns?: BackendMonitorConcernEventDto[];
}

/** Query parameters for listing backend request logs. */
export class ListBackendMonitorRequestLogsRequestDto extends CommonListRequestDto {
  @ApiProperty({ type: String, description: "Application ID (UUID)" })
  @IsNotEmpty()
  @IsUUID()
  applicationId!: string;

  @ApiPropertyOptional({ type: String, description: "Search by path keyword" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @ApiPropertyOptional({ description: "Inclusive start of request_at (ISO 8601)" })
  @IsOptional()
  @IsDateString()
  startTime?: string;

  @ApiPropertyOptional({ description: "Inclusive end of request_at (ISO 8601)" })
  @IsOptional()
  @IsDateString()
  endTime?: string;

  @ApiPropertyOptional({ description: "Exact HTTP response status code filter" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(599)
  statusCode?: number;

  @ApiPropertyOptional({ description: "Exact deployment environment filter", maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  env?: string;

  @ApiPropertyOptional({ description: "Exact reporting instance id filter", maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  instanceId?: string;

  @ApiPropertyOptional({
    description: "Sort field: path | method | status_code | duration_ms | request_at",
  })
  @IsOptional()
  @IsString()
  sortField?: string;

  @ApiPropertyOptional({ description: "Sort direction: asc | desc" })
  @IsOptional()
  @IsString()
  @IsIn(SORT_ORDERS)
  sortOrder?: "asc" | "desc";
}

/** Query parameters for listing backend error logs. */
export class ListBackendMonitorErrorLogsRequestDto extends CommonListRequestDto {
  @ApiProperty({ type: String, description: "Application ID (UUID)" })
  @IsNotEmpty()
  @IsUUID()
  applicationId!: string;

  @ApiPropertyOptional({
    type: String,
    description: "Search by message or path keyword",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @ApiPropertyOptional({ description: "Inclusive start of occurred_at (ISO 8601)" })
  @IsOptional()
  @IsDateString()
  startTime?: string;

  @ApiPropertyOptional({ description: "Inclusive end of occurred_at (ISO 8601)" })
  @IsOptional()
  @IsDateString()
  endTime?: string;

  @ApiPropertyOptional({ description: "Exact HTTP status code filter (0 = non-HTTP errors)" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(599)
  statusCode?: number;

  @ApiPropertyOptional({ description: "Exact deployment environment filter", maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  env?: string;

  @ApiPropertyOptional({ description: "Exact reporting instance id filter", maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  instanceId?: string;

  @ApiPropertyOptional({
    description: "Sort field: type | message | path | status_code | occurred_at",
  })
  @IsOptional()
  @IsString()
  sortField?: string;

  @ApiPropertyOptional({ description: "Sort direction: asc | desc" })
  @IsOptional()
  @IsString()
  @IsIn(SORT_ORDERS)
  sortOrder?: "asc" | "desc";
}

/** Query parameters for listing backend concern events (ADR-102). */
export class ListBackendMonitorConcernEventsRequestDto extends CommonListRequestDto {
  @ApiProperty({ type: String, description: "Application ID (UUID)" })
  @IsNotEmpty()
  @IsUUID()
  applicationId!: string;

  @ApiPropertyOptional({ description: "Search by concern key or message keyword" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @ApiPropertyOptional({ description: "Exact concern key filter", maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  key?: string;

  @ApiPropertyOptional({ enum: CONCERN_STATES, description: "Lifecycle state filter" })
  @IsOptional()
  @IsString()
  @IsIn(CONCERN_STATES as unknown as string[])
  state?: "firing" | "resolved";

  @ApiPropertyOptional({ description: "Inclusive start of occurred_at (ISO 8601)" })
  @IsOptional()
  @IsDateString()
  startTime?: string;

  @ApiPropertyOptional({ description: "Inclusive end of occurred_at (ISO 8601)" })
  @IsOptional()
  @IsDateString()
  endTime?: string;

  @ApiPropertyOptional({ description: "Exact deployment environment filter", maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  env?: string;

  @ApiPropertyOptional({ description: "Exact reporting instance id filter", maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  instanceId?: string;

  @ApiPropertyOptional({
    description: "Sort field: key | state | severity | occurred_at",
  })
  @IsOptional()
  @IsString()
  sortField?: string;

  @ApiPropertyOptional({ description: "Sort direction: asc | desc" })
  @IsOptional()
  @IsString()
  @IsIn(SORT_ORDERS)
  sortOrder?: "asc" | "desc";
}

/** Query parameters for the windowed overview aggregates (ADR-100). */
export class BackendMonitorOverviewRequestDto {
  @ApiProperty({ type: String, description: "Application ID (UUID)" })
  @IsNotEmpty()
  @IsUUID()
  applicationId!: string;

  @ApiPropertyOptional({ description: "Inclusive start of the window (ISO 8601)" })
  @IsOptional()
  @IsDateString()
  startTime?: string;

  @ApiPropertyOptional({ description: "Inclusive end of the window (ISO 8601)" })
  @IsOptional()
  @IsDateString()
  endTime?: string;

  @ApiPropertyOptional({ description: "Exact deployment environment filter", maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  env?: string;

  @ApiPropertyOptional({ description: "Exact reporting instance id filter", maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  instanceId?: string;
}

/** Windowed aggregate metrics returned by GET /backend-monitor/overview. */
export class BackendMonitorOverviewResponseDto {
  @ApiProperty({ description: "Request rows in the window" })
  requestCount!: number;
  @ApiProperty({ description: "Request rows with 400 <= status_code < 500" })
  clientErrorCount!: number;
  @ApiProperty({ description: "Request rows with status_code >= 500" })
  serverErrorCount!: number;
  @ApiProperty({ description: "Error event rows in the window" })
  errorEventCount!: number;
  @ApiProperty({ description: "Concern event rows in the window" })
  concernEventCount!: number;
  @ApiProperty({ description: "Rounded average request duration in milliseconds" })
  avgDurationMs!: number;
  @ApiProperty({ description: "Rounded 95th percentile request duration in milliseconds" })
  p95DurationMs!: number;
}

/** One hourly bucket of backend concern events (ADR-102). */
export class BackendMonitorConcernTrendBucketDto {
  @ApiProperty({ description: "Hour bucket start (UTC, YYYY-MM-DD HH:00:00)" })
  bucket!: string;
  @ApiProperty({ description: "Firing events in the bucket" })
  firingCount!: number;
  @ApiProperty({ description: "Resolved events in the bucket" })
  resolvedCount!: number;
  @ApiProperty({ description: "Total concern events in the bucket" })
  totalCount!: number;
}

/** Hourly concern event trend returned by GET /backend-monitor/concern-trend. */
export class BackendMonitorConcernTrendResponseDto {
  @ApiProperty({ type: BackendMonitorConcernTrendBucketDto, isArray: true })
  buckets!: BackendMonitorConcernTrendBucketDto[];
}

/** One row of backend_monitor_request_logs (ClickHouse snake_case shape). */
export class BackendMonitorRequestLogResponseDto {
  @ApiProperty()
  application_id!: string;
  @ApiProperty()
  request_id!: string;
  @ApiProperty()
  route!: string;
  @ApiProperty()
  path!: string;
  @ApiProperty({ description: "HTTP method in upper-case" })
  method!: string;
  @ApiProperty()
  status_code!: number;
  @ApiProperty()
  request_at!: string;
  @ApiProperty()
  response_at!: string;
  @ApiProperty()
  duration_ms!: number;
  @ApiProperty()
  env!: string;
  @ApiProperty()
  instance_id!: string;
  @ApiProperty()
  app_version!: string;
  @ApiProperty()
  ip!: string;
  @ApiProperty()
  user_agent!: string;
  @ApiProperty()
  ingested_at!: string;
}

/** One row of backend_monitor_error_logs (ClickHouse snake_case shape). */
export class BackendMonitorErrorLogResponseDto {
  @ApiProperty()
  application_id!: string;
  @ApiProperty()
  request_id!: string;
  @ApiProperty()
  fingerprint!: string;
  @ApiProperty({ description: "Error type / class name" })
  type!: string;
  @ApiProperty({ description: "Error message" })
  message!: string;
  @ApiProperty({ description: "Serialized Error.cause chain; empty when absent" })
  cause!: string;
  @ApiProperty({ description: "Full stack trace" })
  stack!: string;
  @ApiProperty()
  route!: string;
  @ApiProperty({ description: "Pathname without query string" })
  path!: string;
  @ApiProperty({ description: "HTTP method in upper-case" })
  method!: string;
  @ApiProperty({ description: "HTTP response status code; 0 for non-HTTP errors" })
  status_code!: number;
  @ApiProperty()
  env!: string;
  @ApiProperty()
  instance_id!: string;
  @ApiProperty()
  app_version!: string;
  @ApiProperty()
  ip!: string;
  @ApiProperty()
  user_agent!: string;
  @ApiProperty({ description: "ISO 8601 timestamp of when the error occurred" })
  occurred_at!: string;
  @ApiProperty()
  ingested_at!: string;
}

export class ListBackendMonitorRequestLogsResponseDto extends CommonListResponseDto<BackendMonitorRequestLogResponseDto> {
  @ApiProperty({ type: BackendMonitorRequestLogResponseDto, isArray: true })
  declare records: BackendMonitorRequestLogResponseDto[];
}

export class ListBackendMonitorErrorLogsResponseDto extends CommonListResponseDto<BackendMonitorErrorLogResponseDto> {
  @ApiProperty({ type: BackendMonitorErrorLogResponseDto, isArray: true })
  declare records: BackendMonitorErrorLogResponseDto[];
}

/** One row of backend_monitor_concern_events (ClickHouse snake_case shape). */
export class BackendMonitorConcernEventResponseDto {
  @ApiProperty()
  application_id!: string;
  @ApiProperty()
  installation_id!: string;
  @ApiProperty({ description: "Concern key, convention <domain>.<event>" })
  key!: string;
  @ApiProperty({ description: "Lifecycle state: firing | resolved" })
  state!: string;
  @ApiProperty({ description: "Severity as reported; empty when omitted" })
  severity!: string;
  @ApiProperty({ description: "Optional human-readable explanation" })
  message!: string;
  @ApiProperty({ description: "JSON text of the shallow payload; empty when omitted" })
  data!: string;
  @ApiProperty()
  env!: string;
  @ApiProperty()
  instance_id!: string;
  @ApiProperty()
  app_version!: string;
  @ApiProperty({ description: "Position inside the ingest batch" })
  event_index!: number;
  @ApiProperty({ description: "Server receive time" })
  occurred_at!: string;
  @ApiProperty()
  ingested_at!: string;
}

export class ListBackendMonitorConcernEventsResponseDto extends CommonListResponseDto<BackendMonitorConcernEventResponseDto> {
  @ApiProperty({ type: BackendMonitorConcernEventResponseDto, isArray: true })
  declare records: BackendMonitorConcernEventResponseDto[];
}

/** Host integration API: enroll a backend-monitor installation (plaintext token returned once). */
export class CreateBackendMonitorInstallationDto {
  @ApiProperty({ description: 'Human-readable label, e.g. "api-prod"' })
  @IsString()
  @MaxLength(255)
  label!: string;

  @ApiPropertyOptional({
    description:
      "Opaque platform-owned tag; the module never parses it. The host-bound BackendMonitorApplicationRefResolver port maps it to the applicationId stamped on ClickHouse rows.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  externalRef?: string;

  @ApiPropertyOptional({ description: "Deployment environment, e.g. prod" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  env?: string;

  @ApiPropertyOptional({ description: "Reporter family, e.g. newbie (refreshed by ingest)", maxLength: 32 })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  runtime?: string;
}

/** Query parameters for listing backend-monitor installations. */
export class ListBackendMonitorInstallationsQueryDto {
  @ApiPropertyOptional({ description: "Filter by platform-owned externalRef" })
  @IsOptional()
  @IsString()
  externalRef?: string;
}
