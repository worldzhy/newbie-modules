import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BackendMonitorLogQueryService } from "./backend-monitor-log-query.service";

interface QueryCall {
  query: string;
  query_params: Record<string, unknown>;
}

function createService(dataRows: Array<Record<string, unknown>>) {
  const calls: QueryCall[] = [];
  const clickhouse = {
    query: async (call: QueryCall) => {
      calls.push(call);
      return {
        json: async () => (calls.length % 2 === 1 ? [{ total: "1" }] : dataRows),
      };
    },
  };
  return {
    service: new BackendMonitorLogQueryService(clickhouse as never),
    calls,
  };
}

describe("BackendMonitorLogQueryService log queries", () => {
  it("keeps request filters, sorting and pagination behavior", async () => {
    const { service, calls } = createService([{ request_id: "request-1" }]);

    const result = await service.listRequestLogs({
      applicationId: "application-1",
      keyword: "api",
      sortField: "duration_ms",
      sortOrder: "asc",
      page: 2,
      pageSize: 10,
    });

    assert.deepEqual(result.records, [{ request_id: "request-1" }]);
    assert.deepEqual(result.pagination, { page: 2, pageSize: 10, countOfCurrentPage: 1, countOfTotal: 1 });
    assert.equal(calls.length, 2);
    assert.ok(calls[0].query.includes("FROM backend_monitor_request_logs"));
    assert.ok(calls[0].query.includes("path ILIKE {keyword:String}"));
    assert.ok(!calls[0].query.includes("message ILIKE"));
    assert.ok(calls[1].query.includes("ORDER BY duration_ms ASC"));
    assert.ok(calls[1].query.includes("ingested_at"));
    assert.ok(!calls[1].query.includes("installation_id"));
    assert.deepEqual(calls[1].query_params, {
      applicationId: "application-1",
      hasKeyword: 1,
      keyword: "%api%",
      hasStartTime: 0,
      startTime: "1970-01-01 00:00:00.000",
      hasEndTime: 0,
      endTime: "1970-01-01 00:00:00.000",
      hasStatusCode: 0,
      statusCode: 0,
      hasEnv: 0,
      env: "",
      hasInstanceId: 0,
      instanceId: "",
      limit: 10,
      offset: 20,
    });
  });

  it("keeps the error sort whitelist and message/path filter", async () => {
    const { service, calls } = createService([{ fingerprint: "fingerprint-1" }]);

    const result = await service.listErrorLogs({
      applicationId: "application-1",
      sortField: "duration_ms",
    });

    assert.deepEqual(result.records, [{ fingerprint: "fingerprint-1" }]);
    assert.deepEqual(result.pagination, { page: 0, pageSize: 20, countOfCurrentPage: 1, countOfTotal: 1 });
    assert.ok(calls[0].query.includes("FROM backend_monitor_error_logs"));
    assert.ok(calls[0].query.includes("message ILIKE {keyword:String} OR path ILIKE {keyword:String}"));
    assert.ok(calls[1].query.includes("cause"));
    assert.ok(calls[1].query.includes("ingested_at"));
    assert.ok(!calls[1].query.includes("installation_id"));
    assert.ok(calls[1].query.includes("ORDER BY occurred_at DESC"));
    assert.deepEqual(calls[1].query_params, {
      applicationId: "application-1",
      hasKeyword: 0,
      keyword: "%",
      hasStartTime: 0,
      startTime: "1970-01-01 00:00:00.000",
      hasEndTime: 0,
      endTime: "1970-01-01 00:00:00.000",
      hasStatusCode: 0,
      statusCode: 0,
      hasEnv: 0,
      env: "",
      hasInstanceId: 0,
      instanceId: "",
      limit: 20,
      offset: 0,
    });
  });

  it("applies the time window and dimension filters with bound parameters", async () => {
    const { service, calls } = createService([{ request_id: "request-1" }]);

    await service.listErrorLogs({
      applicationId: "application-1",
      startTime: "2026-12-26T00:00:00.000Z",
      endTime: "2026-12-26T01:00:00.000Z",
      statusCode: 500,
      env: "prod",
      instanceId: "host-1",
    });

    assert.ok(calls[0].query.includes("occurred_at >= toDateTime64({startTime:String}, 3, 'UTC')"));
    assert.ok(calls[0].query.includes("occurred_at <= toDateTime64({endTime:String}, 3, 'UTC')"));
    assert.ok(calls[0].query.includes("status_code = {statusCode:UInt16}"));
    assert.ok(calls[0].query.includes("env = {env:String}"));
    assert.ok(calls[0].query.includes("instance_id = {instanceId:String}"));
    assert.deepEqual(calls[1].query_params, {
      applicationId: "application-1",
      hasKeyword: 0,
      keyword: "%",
      hasStartTime: 1,
      startTime: "2026-12-26 00:00:00.000",
      hasEndTime: 1,
      endTime: "2026-12-26 01:00:00.000",
      hasStatusCode: 1,
      statusCode: 500,
      hasEnv: 1,
      env: "prod",
      hasInstanceId: 1,
      instanceId: "host-1",
      limit: 20,
      offset: 0,
    });
  });

  it("lists concern events with keyword, key, state and shared dimension filters", async () => {
    const { service, calls } = createService([{ key: "order.payment.failed", state: "firing" }]);

    const result = await service.listConcernEvents({
      applicationId: "application-1",
      keyword: "payment",
      key: "order.payment.failed",
      state: "firing",
      startTime: "2026-12-26T00:00:00.000Z",
      endTime: "2026-12-26T01:00:00.000Z",
      env: "prod",
      instanceId: "host-1",
      sortField: "severity",
      sortOrder: "asc",
      page: 1,
      pageSize: 5,
    });

    assert.deepEqual(result.records, [{ key: "order.payment.failed", state: "firing" }]);
    assert.deepEqual(result.pagination, { page: 1, pageSize: 5, countOfCurrentPage: 1, countOfTotal: 1 });
    assert.ok(calls[0].query.includes("FROM backend_monitor_concern_events"));
    assert.ok(calls[0].query.includes("key ILIKE {keyword:String} OR message ILIKE {keyword:String}"));
    assert.ok(!calls[0].query.includes("status_code"));
    assert.ok(calls[1].query.includes("ORDER BY severity ASC"));
    assert.ok(calls[1].query.includes("data"));
    assert.ok(calls[1].query.includes("installation_id"));
    assert.deepEqual(calls[1].query_params, {
      applicationId: "application-1",
      hasKeyword: 1,
      keyword: "%payment%",
      hasStartTime: 1,
      startTime: "2026-12-26 00:00:00.000",
      hasEndTime: 1,
      endTime: "2026-12-26 01:00:00.000",
      hasEnv: 1,
      env: "prod",
      hasInstanceId: 1,
      instanceId: "host-1",
      hasKey: 1,
      key: "order.payment.failed",
      hasState: 1,
      state: "firing",
      limit: 5,
      offset: 5,
    });
  });

  it("falls back to occurred_at for an unknown concern sort field", async () => {
    const { service, calls } = createService([{ key: "order.payment.failed" }]);

    await service.listConcernEvents({ applicationId: "application-1", sortField: "message" });

    assert.ok(calls[1].query.includes("ORDER BY occurred_at DESC"));
    assert.equal(calls[1].query_params.hasKey, 0);
    assert.equal(calls[1].query_params.hasState, 0);
  });

  it("aggregates hourly concern trend buckets with explicit bounds", async () => {
    const calls: QueryCall[] = [];
    const clickhouse = {
      query: async (call: QueryCall) => {
        calls.push(call);
        return {
          json: async () => [{ bucket: "2026-12-26 00:00:00", firingCount: "2", resolvedCount: "1", totalCount: "3" }],
        };
      },
    };
    const service = new BackendMonitorLogQueryService(clickhouse as never);

    const result = await service.getConcernTrend({
      applicationId: "application-1",
      startTime: "2026-12-26T00:00:00.000Z",
      endTime: "2026-12-26T01:00:00.000Z",
      env: "prod",
      instanceId: "host-1",
    });

    assert.deepEqual(result, {
      buckets: [{ bucket: "2026-12-26 00:00:00", firingCount: 2, resolvedCount: 1, totalCount: 3 }],
    });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].query.includes("FROM backend_monitor_concern_events"));
    assert.ok(calls[0].query.includes("countIf(state = 'firing')"));
    assert.ok(calls[0].query.includes("GROUP BY bucket"));
    assert.deepEqual(calls[0].query_params, {
      applicationId: "application-1",
      hasStartTime: 1,
      startTime: "2026-12-26 00:00:00.000",
      hasEndTime: 1,
      endTime: "2026-12-26 01:00:00.000",
      hasEnv: 1,
      env: "prod",
      hasInstanceId: 1,
      instanceId: "host-1",
    });
  });

  it("defaults the concern trend window to the last 24 hours", async () => {
    const calls: QueryCall[] = [];
    const clickhouse = {
      query: async (call: QueryCall) => {
        calls.push(call);
        return { json: async () => [] };
      },
    };
    const service = new BackendMonitorLogQueryService(clickhouse as never);

    await service.getConcernTrend({ applicationId: "application-1" });

    assert.equal(calls[0].query_params.hasStartTime, 1);
    assert.equal(calls[0].query_params.hasEndTime, 1);
    const start = new Date(String(calls[0].query_params.startTime).replace(" ", "T") + "Z").getTime();
    const end = new Date(String(calls[0].query_params.endTime).replace(" ", "T") + "Z").getTime();
    assert.equal(end - start, 24 * 60 * 60 * 1000);
  });

  it("aggregates windowed overview metrics with the shared filters", async () => {
    const calls: QueryCall[] = [];
    const responses = [
      [{ requestCount: "12", clientErrorCount: "2", serverErrorCount: "1", avgDurationMs: "45", p95DurationMs: "120" }],
      [{ errorEventCount: "3" }],
      [{ concernEventCount: "4" }],
    ];
    const clickhouse = {
      query: async (call: QueryCall) => {
        calls.push(call);
        return { json: async () => responses[calls.length - 1] };
      },
    };
    const service = new BackendMonitorLogQueryService(clickhouse as never);

    const result = await service.getOverview({
      applicationId: "application-1",
      startTime: "2026-12-26T00:00:00.000Z",
      endTime: "2026-12-26T01:00:00.000Z",
      env: "prod",
      instanceId: "host-1",
    });

    assert.deepEqual(result, {
      requestCount: 12,
      clientErrorCount: 2,
      serverErrorCount: 1,
      errorEventCount: 3,
      concernEventCount: 4,
      avgDurationMs: 45,
      p95DurationMs: 120,
    });
    assert.equal(calls.length, 3);
    assert.ok(calls[0].query.includes("FROM backend_monitor_request_logs"));
    assert.ok(calls[0].query.includes("quantile(0.95)(duration_ms)"));
    assert.ok(calls[0].query.includes("request_at >= toDateTime64({startTime:String}, 3, 'UTC')"));
    assert.ok(!calls[0].query.includes("hasKeyword"));
    assert.ok(calls[1].query.includes("FROM backend_monitor_error_logs"));
    assert.ok(calls[1].query.includes("occurred_at >= toDateTime64({startTime:String}, 3, 'UTC')"));
    assert.ok(calls[2].query.includes("FROM backend_monitor_concern_events"));
    assert.ok(calls[2].query.includes("occurred_at >= toDateTime64({startTime:String}, 3, 'UTC')"));
    assert.ok(!calls[2].query.includes("status_code"));
    assert.deepEqual(calls[0].query_params, {
      applicationId: "application-1",
      hasStartTime: 1,
      startTime: "2026-12-26 00:00:00.000",
      hasEndTime: 1,
      endTime: "2026-12-26 01:00:00.000",
      hasStatusCode: 0,
      statusCode: 0,
      hasEnv: 1,
      env: "prod",
      hasInstanceId: 1,
      instanceId: "host-1",
    });
    assert.deepEqual(calls[2].query_params, {
      applicationId: "application-1",
      hasStartTime: 1,
      startTime: "2026-12-26 00:00:00.000",
      hasEndTime: 1,
      endTime: "2026-12-26 01:00:00.000",
      hasEnv: 1,
      env: "prod",
      hasInstanceId: 1,
      instanceId: "host-1",
    });
  });
});
