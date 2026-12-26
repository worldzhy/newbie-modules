import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, Req } from "@nestjs/common";
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { AllowAnyOrigin } from "@devbie/newbie/cors/allow-any-origin.decorator";
import { Installation, PermissionAction } from "@generated/prisma/client";
import { RequirePermission } from "@modules/security/authorization/require-permission.decorator";
import { InstallationAuth } from "@modules/security/authentication/installation/installation.decorator";
import {
  BackendMonitorConcernTrendResponseDto,
  BackendMonitorOverviewRequestDto,
  BackendMonitorOverviewResponseDto,
  CreateBackendMonitorIngestDto,
  ListBackendMonitorConcernEventsRequestDto,
  ListBackendMonitorConcernEventsResponseDto,
  ListBackendMonitorErrorLogsRequestDto,
  ListBackendMonitorErrorLogsResponseDto,
  ListBackendMonitorRequestLogsRequestDto,
  ListBackendMonitorRequestLogsResponseDto,
} from "../backend-monitor.dto";
import { BackendMonitorLogQueryService } from "../services/backend-monitor-log-query.service";
import { BackendMonitorService } from "../services/backend-monitor.service";

@ApiTags("Backend Monitor")
@Controller("backend-monitor")
export class BackendMonitorController {
  constructor(
    private readonly backendMonitorService: BackendMonitorService,
    private readonly logQuery: BackendMonitorLogQueryService,
  ) {}

  /**
   * Batched ingestion endpoint for backend applications (ADR-009).
   * Authentication is the installation report token presented
   * as `Authorization: Bearer <token>` (X-Backend-Monitor-Token is a
   * deprecated alias during the SDK migration window), resolved by the
   * InstallationAuthGuard. One call carries request metrics and/or errors,
   * enabling at most one insert per table.
   */
  @ApiOperation({ summary: "Ingest a batch of backend request/error events" })
  @ApiHeader({
    name: "X-Backend-Monitor-Token",
    description: "Deprecated alias; prefer Authorization: Bearer <token>",
    required: false,
  })
  @ApiResponse({ status: 204, description: "Batch accepted." })
  @ApiResponse({ status: 400, description: "Empty batch or invalid event payload." })
  @ApiResponse({ status: 401, description: "Invalid or missing monitor installation token." })
  @ApiResponse({ status: 413, description: "An event array exceeds the batch limit." })
  @HttpCode(HttpStatus.NO_CONTENT)
  @InstallationAuth("backend-monitor")
  @AllowAnyOrigin()
  @Post("ingest")
  async ingest(
    @Req() req: Request & { installation: Installation },
    @Body() body: CreateBackendMonitorIngestDto,
  ): Promise<void> {
    await this.backendMonitorService.ingest(req.installation, body);
  }

  /** Windowed aggregate metrics backing the monitoring overview cards (ADR-100). */
  @ApiOperation({ summary: "Get windowed overview aggregates for an application" })
  @ApiResponse({ status: 200, type: BackendMonitorOverviewResponseDto })
  @Get("overview")
  @RequirePermission(PermissionAction.List, "BackendMonitorLog")
  async getOverview(@Query() query: BackendMonitorOverviewRequestDto) {
    return await this.logQuery.getOverview(query);
  }

  /**
   * Paginated request logs for one application. Backs the monitoring UI list;
   * keeps the snake_case row shape and the legacy query contract extended with
   * optional time-window / status / dimension filters (ADR-099).
   */
  @ApiOperation({ summary: "List backend request logs for an application" })
  @ApiResponse({ status: 200, type: ListBackendMonitorRequestLogsResponseDto })
  @Get("request-logs")
  @RequirePermission(PermissionAction.List, "BackendMonitorLog")
  async listRequestLogs(@Query() query: ListBackendMonitorRequestLogsRequestDto) {
    return await this.logQuery.listRequestLogs(query);
  }

  /** Paginated error logs for one application (same optional filters, ADR-099). */
  @ApiOperation({ summary: "List backend error logs for an application" })
  @ApiResponse({ status: 200, type: ListBackendMonitorErrorLogsResponseDto })
  @Get("error-logs")
  @RequirePermission(PermissionAction.List, "BackendMonitorLog")
  async listErrorLogs(@Query() query: ListBackendMonitorErrorLogsRequestDto) {
    return await this.logQuery.listErrorLogs(query);
  }

  /**
   * Paginated concern events for one application (newbie-modules ADR-102).
   * Reads the stored event stream; catalog and alert projections stay on the
   * host application layer.
   */
  @ApiOperation({ summary: "List backend concern events for an application" })
  @ApiResponse({ status: 200, type: ListBackendMonitorConcernEventsResponseDto })
  @Get("concern-events")
  @RequirePermission(PermissionAction.List, "BackendMonitorLog")
  async listConcernEvents(@Query() query: ListBackendMonitorConcernEventsRequestDto) {
    return await this.logQuery.listConcernEvents(query);
  }

  /**
   * Hourly concern event trend for one application (newbie-modules ADR-102).
   * Defaults to the last 24 hours when the window is omitted.
   */
  @ApiOperation({ summary: "Get hourly backend concern event trend for an application" })
  @ApiResponse({ status: 200, type: BackendMonitorConcernTrendResponseDto })
  @Get("concern-trend")
  @RequirePermission(PermissionAction.List, "BackendMonitorLog")
  async getConcernTrend(@Query() query: BackendMonitorOverviewRequestDto) {
    return await this.logQuery.getConcernTrend(query);
  }
}
