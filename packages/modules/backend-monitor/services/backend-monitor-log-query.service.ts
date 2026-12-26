import { Injectable } from "@nestjs/common";
import { ClickHouseService, toClickHouseDateTime } from "@devbie/newbie-clickhouse";
import type { CommonListResponseDto } from "@devbie/newbie/common.dto";
import {
  BackendMonitorOverviewRequestDto,
  ListBackendMonitorConcernEventsRequestDto,
  ListBackendMonitorErrorLogsRequestDto,
  ListBackendMonitorRequestLogsRequestDto,
} from "../backend-monitor.dto";

interface LogQuerySpec {
  table: string;
  selectColumns: string;
  keywordPredicate?: string;
  /** Event time column the startTime/endTime window applies to. */
  timeColumn: string;
  allowedSortFields: ReadonlySet<string>;
  defaultSortField: string;
  /** False for tables without a status_code column (concern events). */
  hasStatusCode?: boolean;
  /** Additional exact-match string filters rendered as flag-guarded predicates. */
  exactFilters?: ReadonlyArray<{ param: string; column: string }>;
}

/** Filters shared by the log list queries and the overview aggregates (ADR-099/100). */
interface LogFilterInput {
  applicationId: string;
  keyword?: string;
  startTime?: string;
  endTime?: string;
  statusCode?: number;
  env?: string;
  instanceId?: string;
  key?: string;
  state?: string;
}

interface LogListQuery extends LogFilterInput {
  sortField?: string;
  sortOrder?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

/** Trusted query fragments; client values remain bound parameters. */
const REQUEST_LOG_QUERY: LogQuerySpec = {
  table: "backend_monitor_request_logs",
  selectColumns: `application_id, request_id, route, path, method, status_code,
    request_at, response_at, duration_ms, env, instance_id, app_version,
    ip, user_agent, ingested_at`,
  keywordPredicate: "path ILIKE {keyword:String}",
  timeColumn: "request_at",
  allowedSortFields: new Set(["path", "method", "status_code", "duration_ms", "request_at"]),
  defaultSortField: "request_at",
};

const ERROR_LOG_QUERY: LogQuerySpec = {
  table: "backend_monitor_error_logs",
  selectColumns: `application_id, request_id, fingerprint, type, message, cause, stack,
    route, path, method, status_code, env, instance_id, app_version,
    ip, user_agent, occurred_at, ingested_at`,
  keywordPredicate: "message ILIKE {keyword:String} OR path ILIKE {keyword:String}",
  timeColumn: "occurred_at",
  allowedSortFields: new Set(["type", "message", "path", "status_code", "occurred_at"]),
  defaultSortField: "occurred_at",
};

/** Overview aggregates reuse the list filter semantics without a keyword clause. */
const OVERVIEW_REQUEST_QUERY: LogQuerySpec = {
  table: "backend_monitor_request_logs",
  selectColumns: "",
  timeColumn: "request_at",
  allowedSortFields: new Set(),
  defaultSortField: "request_at",
};

const OVERVIEW_ERROR_QUERY: LogQuerySpec = {
  table: "backend_monitor_error_logs",
  selectColumns: "",
  timeColumn: "occurred_at",
  allowedSortFields: new Set(),
  defaultSortField: "occurred_at",
};

const CONCERN_EVENT_QUERY: LogQuerySpec = {
  table: "backend_monitor_concern_events",
  selectColumns: `application_id, installation_id, key, state, severity, message, data,
    env, instance_id, app_version, event_index, occurred_at, ingested_at`,
  keywordPredicate: "key ILIKE {keyword:String} OR message ILIKE {keyword:String}",
  timeColumn: "occurred_at",
  allowedSortFields: new Set(["key", "state", "severity", "occurred_at"]),
  defaultSortField: "occurred_at",
  hasStatusCode: false,
  exactFilters: [
    { param: "key", column: "key" },
    { param: "state", column: "state" },
  ],
};

const OVERVIEW_CONCERN_QUERY: LogQuerySpec = {
  table: "backend_monitor_concern_events",
  selectColumns: "",
  timeColumn: "occurred_at",
  allowedSortFields: new Set(),
  defaultSortField: "occurred_at",
  hasStatusCode: false,
};

/** ClickHouse ORDER BY direction for a validated query sort order. */
function orderDirection(sortOrder: "asc" | "desc" | undefined): "ASC" | "DESC" {
  return sortOrder === "asc" ? "ASC" : "DESC";
}

/**
 * Placeholder bound when an optional window bound is absent. ClickHouse
 * evaluates both operands of the flag-guarded OR, so the DateTime64 cast must
 * always parse even when `hasStartTime` / `hasEndTime` is 0.
 */
const ABSENT_BOUND_DATETIME = "1970-01-01 00:00:00.000";

/** Coerces a ClickHouse JSON value (UInt64 arrives as a string) into a finite number. */
function toNumber(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * One row of backend_monitor_request_logs returned by the list API.
 * `installation_id` is stored on every row but intentionally not part of the
 * query projection: application_id stays the leading partition/sort key so the
 * frontend query contract is unchanged.
 */
export interface RequestLogRow {
  application_id: string;
  request_id: string;
  route: string;
  path: string;
  method: string;
  status_code: number;
  request_at: string;
  response_at: string;
  duration_ms: number;
  env: string;
  instance_id: string;
  app_version: string;
  ip: string;
  user_agent: string;
  ingested_at: string;
}

/** One row of backend_monitor_error_logs returned by the list API. */
export interface ErrorLogRow {
  application_id: string;
  request_id: string;
  fingerprint: string;
  type: string;
  message: string;
  cause: string;
  stack: string;
  route: string;
  path: string;
  method: string;
  status_code: number;
  env: string;
  instance_id: string;
  app_version: string;
  ip: string;
  user_agent: string;
  occurred_at: string;
  ingested_at: string;
}

/** One row of backend_monitor_concern_events returned by the list API. */
export interface ConcernEventRow {
  application_id: string;
  installation_id: string;
  key: string;
  state: string;
  severity: string;
  message: string;
  data: string;
  env: string;
  instance_id: string;
  app_version: string;
  event_index: number;
  occurred_at: string;
  ingested_at: string;
}

/** Windowed aggregate metrics backing the monitoring overview (ADR-100). */
export interface BackendMonitorOverview {
  requestCount: number;
  clientErrorCount: number;
  serverErrorCount: number;
  errorEventCount: number;
  concernEventCount: number;
  avgDurationMs: number;
  p95DurationMs: number;
}

/** One hourly bucket of the concern event trend. */
export interface ConcernTrendBucket {
  bucket: string;
  firingCount: number;
  resolvedCount: number;
  totalCount: number;
}

/** Paginated log list payload matching the framework list response envelope. */
export type BackendMonitorLogPage<T> = Pick<CommonListResponseDto<T>, "records" | "pagination">;

/** Paginated, application-scoped log queries backing the monitoring UI. */
@Injectable()
export class BackendMonitorLogQueryService {
  constructor(private readonly clickhouse: ClickHouseService) {}

  /** Queries paginated request logs. All values are bound as query parameters. */
  async listRequestLogs(query: ListBackendMonitorRequestLogsRequestDto): Promise<BackendMonitorLogPage<RequestLogRow>> {
    return this.queryLogs<RequestLogRow>(query, REQUEST_LOG_QUERY);
  }

  /** Queries paginated error logs. All values are bound as query parameters. */
  async listErrorLogs(query: ListBackendMonitorErrorLogsRequestDto): Promise<BackendMonitorLogPage<ErrorLogRow>> {
    return this.queryLogs<ErrorLogRow>(query, ERROR_LOG_QUERY);
  }

  /** Queries paginated concern events. All values are bound as query parameters. */
  async listConcernEvents(
    query: ListBackendMonitorConcernEventsRequestDto,
  ): Promise<BackendMonitorLogPage<ConcernEventRow>> {
    return this.queryLogs<ConcernEventRow>(query, CONCERN_EVENT_QUERY);
  }

  /**
   * Hourly concern event trend. When the caller omits the window it defaults
   * to the last 24 hours so the chart never scans the whole retention.
   */
  async getConcernTrend(query: BackendMonitorOverviewRequestDto): Promise<{ buckets: ConcernTrendBucket[] }> {
    const end = query.endTime ? new Date(query.endTime) : new Date();
    const start = query.startTime ? new Date(query.startTime) : new Date(end.getTime() - 24 * 60 * 60 * 1000);
    const filter = this.buildFilter(
      { ...query, startTime: start.toISOString(), endTime: end.toISOString() },
      OVERVIEW_CONCERN_QUERY,
    );
    const result = await this.clickhouse.query({
      query: `
        SELECT
          formatDateTime(toStartOfHour(occurred_at), '%Y-%m-%d %H:00:00') AS bucket,
          countIf(state = 'firing') AS firingCount,
          countIf(state = 'resolved') AS resolvedCount,
          count() AS totalCount
        FROM ${OVERVIEW_CONCERN_QUERY.table}
        ${filter.where}
        GROUP BY bucket
        ORDER BY bucket ASC
        LIMIT 720
      `,
      query_params: filter.params,
      format: "JSONEachRow",
    });
    const rows = (await result.json()) as Array<Record<string, unknown>>;
    return {
      buckets: rows.map((row) => ({
        bucket: String(row.bucket ?? ""),
        firingCount: toNumber(row.firingCount),
        resolvedCount: toNumber(row.resolvedCount),
        totalCount: toNumber(row.totalCount),
      })),
    };
  }

  /** Queries windowed overview aggregates from the request and error tables. */
  async getOverview(query: BackendMonitorOverviewRequestDto): Promise<BackendMonitorOverview> {
    const requestFilter = this.buildFilter(query, OVERVIEW_REQUEST_QUERY);
    const requestResult = await this.clickhouse.query({
      query: `
        SELECT
          count() AS requestCount,
          countIf(status_code >= 400 AND status_code < 500) AS clientErrorCount,
          countIf(status_code >= 500) AS serverErrorCount,
          ifNotFinite(round(avg(duration_ms)), 0) AS avgDurationMs,
          ifNotFinite(round(quantile(0.95)(duration_ms)), 0) AS p95DurationMs
        FROM ${OVERVIEW_REQUEST_QUERY.table}
        ${requestFilter.where}
      `,
      query_params: requestFilter.params,
      format: "JSONEachRow",
    });
    const requestRows = (await requestResult.json()) as Array<Record<string, unknown>>;
    const row = requestRows[0] ?? {};

    const errorFilter = this.buildFilter(query, OVERVIEW_ERROR_QUERY);
    const errorResult = await this.clickhouse.query({
      query: `
        SELECT count() AS errorEventCount
        FROM ${OVERVIEW_ERROR_QUERY.table}
        ${errorFilter.where}
      `,
      query_params: errorFilter.params,
      format: "JSONEachRow",
    });
    const errorRows = (await errorResult.json()) as Array<Record<string, unknown>>;

    const concernFilter = this.buildFilter(query, OVERVIEW_CONCERN_QUERY);
    const concernResult = await this.clickhouse.query({
      query: `
        SELECT count() AS concernEventCount
        FROM ${OVERVIEW_CONCERN_QUERY.table}
        ${concernFilter.where}
      `,
      query_params: concernFilter.params,
      format: "JSONEachRow",
    });
    const concernRows = (await concernResult.json()) as Array<Record<string, unknown>>;

    return {
      requestCount: toNumber(row.requestCount),
      clientErrorCount: toNumber(row.clientErrorCount),
      serverErrorCount: toNumber(row.serverErrorCount),
      errorEventCount: toNumber(errorRows[0]?.errorEventCount),
      concernEventCount: toNumber(concernRows[0]?.concernEventCount),
      avgDurationMs: toNumber(row.avgDurationMs),
      p95DurationMs: toNumber(row.p95DurationMs),
    };
  }

  private async queryLogs<T>(query: LogListQuery, spec: LogQuerySpec): Promise<BackendMonitorLogPage<T>> {
    const safeField = spec.allowedSortFields.has(query.sortField ?? "") ? query.sortField! : spec.defaultSortField;
    const safeOrder = orderDirection(query.sortOrder);
    const { where, params } = this.buildFilter(query, spec);
    const { page = 0, pageSize = 20 } = query;

    const countResult = await this.clickhouse.query({
      query: `
        SELECT count() AS total
        FROM ${spec.table}
        ${where}
      `,
      query_params: params,
      format: "JSONEachRow",
    });
    const countRows = (await countResult.json()) as Array<{ total: string }>;
    const total = parseInt(countRows[0]?.total ?? "0", 10);

    const dataResult = await this.clickhouse.query({
      query: `
        SELECT ${spec.selectColumns}
        FROM ${spec.table}
        ${where}
        ORDER BY ${safeField} ${safeOrder}
        LIMIT {limit:UInt32} OFFSET {offset:UInt32}
      `,
      query_params: { ...params, limit: pageSize, offset: page * pageSize },
      format: "JSONEachRow",
    });
    const records = (await dataResult.json()) as T[];

    return {
      records,
      pagination: { page, pageSize, countOfCurrentPage: records.length, countOfTotal: total },
    };
  }

  /** Builds the bound WHERE clause shared by list queries and overview aggregates. */
  private buildFilter(query: LogFilterInput, spec: LogQuerySpec): { where: string; params: Record<string, unknown> } {
    const startTime = query.startTime ? toClickHouseDateTime(new Date(query.startTime)) : ABSENT_BOUND_DATETIME;
    const endTime = query.endTime ? toClickHouseDateTime(new Date(query.endTime)) : ABSENT_BOUND_DATETIME;
    const params: Record<string, unknown> = {
      applicationId: query.applicationId,
      hasStartTime: query.startTime ? 1 : 0,
      startTime,
      hasEndTime: query.endTime ? 1 : 0,
      endTime,
      hasEnv: query.env ? 1 : 0,
      env: query.env ?? "",
      hasInstanceId: query.instanceId ? 1 : 0,
      instanceId: query.instanceId ?? "",
    };
    if (spec.hasStatusCode !== false) {
      params.hasStatusCode = query.statusCode !== undefined ? 1 : 0;
      params.statusCode = query.statusCode ?? 0;
    }
    const clauses = ["application_id = {applicationId:UUID}"];
    if (spec.keywordPredicate) {
      params.hasKeyword = query.keyword ? 1 : 0;
      params.keyword = query.keyword ? `%${query.keyword}%` : "%";
      clauses.push(`({hasKeyword:UInt8} = 0 OR ${spec.keywordPredicate})`);
    }
    clauses.push(
      `({hasStartTime:UInt8} = 0 OR ${spec.timeColumn} >= toDateTime64({startTime:String}, 3, 'UTC'))`,
      `({hasEndTime:UInt8} = 0 OR ${spec.timeColumn} <= toDateTime64({endTime:String}, 3, 'UTC'))`,
    );
    if (spec.hasStatusCode !== false) {
      clauses.push("({hasStatusCode:UInt8} = 0 OR status_code = {statusCode:UInt16})");
    }
    clauses.push(
      "({hasEnv:UInt8} = 0 OR env = {env:String})",
      "({hasInstanceId:UInt8} = 0 OR instance_id = {instanceId:String})",
    );
    for (const filter of spec.exactFilters ?? []) {
      const value = (query as unknown as Record<string, unknown>)[filter.param];
      const hasFlag = `has${filter.param.charAt(0).toUpperCase()}${filter.param.slice(1)}`;
      params[hasFlag] = value ? 1 : 0;
      params[filter.param] = value ?? "";
      clauses.push(`({${hasFlag}:UInt8} = 0 OR ${filter.column} = {${filter.param}:String})`);
    }
    return { where: `WHERE ${clauses.join("\n          AND ")}`, params };
  }
}
