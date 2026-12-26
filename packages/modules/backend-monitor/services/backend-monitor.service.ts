import { BadRequestException, Injectable, PayloadTooLargeException } from "@nestjs/common";
import { Installation } from "@generated/prisma/client";
import { ClickHouseService, toClickHouseDateTime } from "@devbie/newbie-clickhouse";
import { computeErrorFingerprint } from "../error-fingerprint.util";
import {
  BackendMonitorConcernEventDto,
  BackendMonitorErrorEventDto,
  BackendMonitorRequestEventDto,
  CreateBackendMonitorIngestDto,
  INGEST_BATCH_LIMIT,
} from "../backend-monitor.dto";
import { BackendMonitorIngestIdentityResolver } from "./backend-monitor-ingest-identity.resolver";

/** Accepted client-clock skew into the past. */
const MAX_PAST_SKEW_MS = 60 * 60 * 1000; // 1 hour
/** Accepted client-clock skew into the future. */
const MAX_FUTURE_SKEW_MS = 60 * 1000; // 1 minute

/** Batch-level dimensions stamped on every stored row. */
interface IngestRowContext {
  applicationId: string;
  installationId: string;
  env: string;
  instanceId: string;
  appVersion: string;
}

/** Row inserted into backend_monitor_request_logs. */
interface RequestLogWriteRow {
  application_id: string;
  installation_id: string;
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
}

/** Row inserted into backend_monitor_error_logs. */
interface ErrorLogWriteRow {
  application_id: string;
  installation_id: string;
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
}

/** Row inserted into backend_monitor_concern_events. */
interface ConcernLogWriteRow {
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
}

/** Stores batches of backend request, error and concern events in ClickHouse. */
@Injectable()
export class BackendMonitorService {
  constructor(
    private readonly clickhouse: ClickHouseService,
    private readonly ingestIdentity: BackendMonitorIngestIdentityResolver,
  ) {}

  /**
   * Inserts one authenticated batch into ClickHouse with at most one multi-row
   * insert per non-empty event array. The installation id is stamped on every
   * row; application_id is mapped from the installation's externalRef so
   * existing application-scoped queries keep working unchanged.
   */
  async ingest(installation: Installation, body: CreateBackendMonitorIngestDto): Promise<void> {
    const env = body.env ?? "";
    const instanceId = body.instanceId ?? "";
    const appVersion = body.appVersion ?? "";

    // Authentication happened upstream in the InstallationAuthGuard (ADR-009);
    // refresh liveness/facts under the resolver's write throttle.
    const identity = this.ingestIdentity.resolveForIngest(installation);
    await this.ingestIdentity.touchOnIngest(identity.installationId, {
      env: env || undefined,
      appVersion: appVersion || undefined,
      instanceId: instanceId || undefined,
      runtime: body.runtime || undefined,
      droppedEvents: body.droppedEvents,
      failedBatches: body.failedBatches,
    });

    const requests = body.requests ?? [];
    const errors = body.errors ?? [];
    const concerns = body.concerns ?? [];
    if (requests.length === 0 && errors.length === 0 && concerns.length === 0) {
      throw new BadRequestException('At least one of "requests", "errors" or "concerns" must be non-empty.');
    }
    if (
      requests.length > INGEST_BATCH_LIMIT ||
      errors.length > INGEST_BATCH_LIMIT ||
      concerns.length > INGEST_BATCH_LIMIT
    ) {
      throw new PayloadTooLargeException(`Each event array must contain at most ${INGEST_BATCH_LIMIT} items.`);
    }

    const context: IngestRowContext = {
      applicationId: identity.applicationId,
      installationId: identity.installationId,
      env,
      instanceId,
      appVersion,
    };

    if (requests.length > 0) {
      await this.clickhouse.insert({
        table: "backend_monitor_request_logs",
        values: requests.map((event) => this.toRequestRow(event, context)),
        format: "JSONEachRow",
      });
    }

    if (errors.length > 0) {
      await this.clickhouse.insert({
        table: "backend_monitor_error_logs",
        values: errors.map((event) => this.toErrorRow(event, context)),
        format: "JSONEachRow",
      });
    }

    // Concerns are stored like requests and errors: ingest only validates and
    // persists the events, consumers project catalog rows and alert lifecycles
    // from the table (newbie-modules ADR-102).
    if (concerns.length > 0) {
      const receivedAt = new Date();
      await this.clickhouse.insert({
        table: "backend_monitor_concern_events",
        values: concerns.map((event, index) => this.toConcernRow(event, context, index, receivedAt)),
        format: "JSONEachRow",
      });
    }
  }

  /** Builds the stored concern event row; `event_index` preserves batch order. */
  private toConcernRow(
    event: BackendMonitorConcernEventDto,
    context: IngestRowContext,
    eventIndex: number,
    receivedAt: Date,
  ): ConcernLogWriteRow {
    return {
      application_id: context.applicationId,
      installation_id: context.installationId,
      key: event.key,
      state: event.state ?? "firing",
      severity: event.severity ?? "",
      message: event.message ?? "",
      data: event.data ? JSON.stringify(event.data) : "",
      env: context.env,
      instance_id: context.instanceId,
      app_version: context.appVersion,
      event_index: eventIndex,
      occurred_at: toClickHouseDateTime(receivedAt),
    };
  }

  /**
   * Builds the stored request row. Duration is recomputed server-side; client
   * timestamps outside the accepted clock-skew window fall back to the receive
   * time so partitions are never polluted by bogus clocks.
   */
  private toRequestRow(event: BackendMonitorRequestEventDto, context: IngestRowContext): RequestLogWriteRow {
    const requestAt = new Date(event.requestAt);
    const responseAt = new Date(event.responseAt);
    const now = new Date();
    const valid = this.isTrustedTimestamp(requestAt, now) && this.isTrustedTimestamp(responseAt, now);

    const safeRequestAt = valid ? requestAt : now;
    const safeResponseAt = valid ? responseAt : now;
    const durationMs = valid ? Math.max(0, safeResponseAt.getTime() - safeRequestAt.getTime()) : 0;

    return {
      application_id: context.applicationId,
      installation_id: context.installationId,
      request_id: event.requestId,
      route: event.route ?? "",
      path: event.path,
      method: event.method.toUpperCase(),
      status_code: event.statusCode,
      request_at: toClickHouseDateTime(safeRequestAt),
      response_at: toClickHouseDateTime(safeResponseAt),
      duration_ms: durationMs,
      env: context.env,
      instance_id: context.instanceId,
      app_version: context.appVersion,
      ip: event.ip ?? "",
      user_agent: event.userAgent ?? "",
    };
  }

  /** Builds the stored error row, including the server-computed fingerprint. */
  private toErrorRow(event: BackendMonitorErrorEventDto, context: IngestRowContext): ErrorLogWriteRow {
    const occurredAt = new Date(event.occurredAt);
    const safeOccurredAt = this.isTrustedTimestamp(occurredAt, new Date()) ? occurredAt : new Date();

    return {
      application_id: context.applicationId,
      installation_id: context.installationId,
      request_id: event.requestId ?? "",
      fingerprint: computeErrorFingerprint(event.type, event.message, event.stack),
      type: event.type,
      message: event.message,
      cause: event.cause ?? "",
      stack: event.stack ?? "",
      route: event.route ?? "",
      path: event.path ?? "",
      method: event.method ? event.method.toUpperCase() : "",
      status_code: event.statusCode ?? 0,
      env: context.env,
      instance_id: context.instanceId,
      app_version: context.appVersion,
      ip: event.ip ?? "",
      user_agent: event.userAgent ?? "",
      occurred_at: toClickHouseDateTime(safeOccurredAt),
    };
  }

  /**
   * Timestamps must be parseable and within [now - 1h, now + 1min]. The wide
   * past bound tolerates retries/back-pressure; the tight future bound blocks
   * bad clocks from creating empty future partitions.
   */
  private isTrustedTimestamp(date: Date, now: Date): boolean {
    if (Number.isNaN(date.getTime())) return false;
    return date.getTime() >= now.getTime() - MAX_PAST_SKEW_MS && date.getTime() <= now.getTime() + MAX_FUTURE_SKEW_MS;
  }
}
