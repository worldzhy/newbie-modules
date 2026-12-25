import { Global, Module } from "@nestjs/common";
import { InstallationKindRegistry, InstallationKindWire } from "@modules/security/installation/installation-kind";
import { BackendMonitorController } from "./controllers/backend-monitor.controller";
import { InstallationController } from "./controllers/installation.controller";
import { BackendMonitorIngestIdentityResolver } from "./services/backend-monitor-ingest-identity.resolver";
import { BackendMonitorLogQueryService } from "./services/backend-monitor-log-query.service";
import { BackendMonitorService } from "./services/backend-monitor.service";
import {
  BackendMonitorInstallationService,
  ONLINE_THRESHOLD_SECONDS,
  REPORT_INTERVAL_SECONDS,
} from "./services/backend-monitor-installation.service";

/**
 * BackendMonitorModule
 *
 * Server-side ingestion for backend applications. Accepts batched request
 * metrics and error reports authenticated by an installation report token from
 * the shared `Installation` table (module/security, nightwatch-backend
 * ADR-078), and stores them in ClickHouse. Query endpoints back the monitoring
 * UI's request/error log lists. The former ai-analysis sub-feature moved to the
 * consuming project's application layer as project-level "analysis" (ADR-011 in
 * nightwatch-backend) — it spans the project roster, frontend-monitor tables
 * and the llm module, none of which belong to this module's domain.
 *
 * ClickHouse DDL ships in this module's `clickhouse/migrations/` directory and
 * is applied by the clickhouse module's forward migration runner (ADR-008).
 */
@Global()
@Module({
  controllers: [BackendMonitorController, InstallationController],
  providers: [
    BackendMonitorService,
    BackendMonitorLogQueryService,
    BackendMonitorInstallationService,
    BackendMonitorIngestIdentityResolver,
  ],
  // BackendMonitorInstallationService is exported for consuming projects whose
  // application layer provisions installations (e.g. nightwatch).
  exports: [BackendMonitorService, BackendMonitorInstallationService],
})
export class BackendMonitorModule {
  constructor(registry: InstallationKindRegistry) {
    // Declare this collector's kind once (nightwatch-backend ADR-078 decision 3).
    // Security executes the declaration and holds no backend-monitor-specific
    // constant.
    registry.register({
      kind: InstallationKindWire.BACKEND_MONITOR,
      endpoint: "/backend-monitor/ingest",
      reportIntervalSeconds: REPORT_INTERVAL_SECONDS,
      offlineAfterSeconds: ONLINE_THRESHOLD_SECONDS,
      requiresAppKey: false,
      budget: { perKey: { points: 120, durationSeconds: 60 }, scope: "token" },
      legacyHeader: "x-backend-monitor-token",
    });
  }
}
