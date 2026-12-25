import { Injectable } from "@nestjs/common";
import { ClickHouseService } from "@devbie/newbie-clickhouse";
import type { CommonListResponseDto } from "@devbie/newbie/common.dto";
import { ListBackendMonitorErrorLogsRequestDto, ListBackendMonitorRequestLogsRequestDto } from "../backend-monitor.dto";

interface LogQuerySpec {
  table: string;
  selectColumns: string;
  keywordPredicate: string;
  allowedSortFields: ReadonlySet<string>;
  defaultSortField: string;
}

/** Trusted query fragments; client values remain bound parameters. */
const REQUEST_LOG_QUERY: LogQuerySpec = {
  table: "backend_monitor_request_logs",
  selectColumns: `application_id, request_id, route, path, method, status_code,
    request_at, response_at, duration_ms, env, instance_id, app_version,
    ip, user_agent, ingested_at`,
  keywordPredicate: "path ILIKE {keyword:String}",
  allowedSortFields: new Set(["path", "method", "status_code", "duration_ms", "request_at"]),
  defaultSortField: "request_at",
};

const ERROR_LOG_QUERY: LogQuerySpec = {
  table: "backend_monitor_error_logs",
  selectColumns: `application_id, request_id, fingerprint, type, message, cause, stack,
    route, path, method, status_code, env, instance_id, app_version,
    ip, user_agent, occurred_at, ingested_at`,
  keywordPredicate: "message ILIKE {keyword:String} OR path ILIKE {keyword:String}",
  allowedSortFields: new Set(["type", "message", "path", "status_code", "occurred_at"]),
  defaultSortField: "occurred_at",
};

/** ClickHouse ORDER BY direction for a validated query sort order. */
function orderDirection(sortOrder: "asc" | "desc" | undefined): "ASC" | "DESC" {
  return sortOrder === "asc" ? "ASC" : "DESC";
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

  private async queryLogs<T>(
    query: ListBackendMonitorRequestLogsRequestDto | ListBackendMonitorErrorLogsRequestDto,
    spec: LogQuerySpec,
  ): Promise<BackendMonitorLogPage<T>> {
    const safeField = spec.allowedSortFields.has(query.sortField ?? "") ? query.sortField! : spec.defaultSortField;
    const safeOrder = orderDirection(query.sortOrder);
    const keyword = query.keyword ? `%${query.keyword}%` : "%";
    const { page = 0, pageSize = 20 } = query;
    const queryParams = {
      applicationId: query.applicationId,
      hasKeyword: query.keyword ? 1 : 0,
      keyword,
    };

    const countResult = await this.clickhouse.query({
      query: `
        SELECT count() AS total
        FROM ${spec.table}
        WHERE application_id = {applicationId:UUID}
          AND ({hasKeyword:UInt8} = 0 OR ${spec.keywordPredicate})
      `,
      query_params: queryParams,
      format: "JSONEachRow",
    });
    const countRows = (await countResult.json()) as Array<{ total: string }>;
    const total = parseInt(countRows[0]?.total ?? "0", 10);

    const dataResult = await this.clickhouse.query({
      query: `
        SELECT ${spec.selectColumns}
        FROM ${spec.table}
        WHERE application_id = {applicationId:UUID}
          AND ({hasKeyword:UInt8} = 0 OR ${spec.keywordPredicate})
        ORDER BY ${safeField} ${safeOrder}
        LIMIT {limit:UInt32} OFFSET {offset:UInt32}
      `,
      query_params: { ...queryParams, limit: pageSize, offset: page * pageSize },
      format: "JSONEachRow",
    });
    const records = (await dataResult.json()) as T[];

    return {
      records,
      pagination: { page, pageSize, countOfCurrentPage: records.length, countOfTotal: total },
    };
  }
}
