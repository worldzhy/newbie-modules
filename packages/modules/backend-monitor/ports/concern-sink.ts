import type { BackendMonitorConcernEventDto } from "../backend-monitor.dto";

/**
 * Host port receiving business concern events from ingest (ADR-101). The module
 * stays free of alert/catalog concerns: it validates and forwards each event in
 * order; the host maps the application to its project, upserts its concern
 * catalog and drives the alert lifecycle.
 */
export const backendMonitorConcernSinkToken = "BACKEND_MONITOR_CONCERN_SINK";

/** Batch-level identity stamped next to every concern event. */
export interface BackendMonitorConcernContext {
  applicationId: string;
  installationId: string;
  env: string;
  instanceId: string;
  appVersion: string;
}

/** Optional host integration port; unbound means concerns are accepted and ignored. */
export interface BackendMonitorConcernSink {
  handle(event: BackendMonitorConcernEventDto, context: BackendMonitorConcernContext): Promise<void> | void;
}
