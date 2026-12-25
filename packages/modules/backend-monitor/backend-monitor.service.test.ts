import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BackendMonitorService } from "./backend-monitor.service";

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
    service: new BackendMonitorService(clickhouse as never, undefined as never),
    calls,
  };
}

describe("BackendMonitorService log queries", () => {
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
    assert.deepEqual(calls[1].query_params, {
      applicationId: "application-1",
      hasKeyword: 1,
      keyword: "%api%",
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
    assert.ok(calls[1].query.includes("ORDER BY occurred_at DESC"));
    assert.deepEqual(calls[1].query_params, {
      applicationId: "application-1",
      hasKeyword: 0,
      keyword: "%",
      limit: 20,
      offset: 0,
    });
  });
});

describe("BackendMonitorService ingest", () => {
  it("stores the error cause and forwards runtime plus collector counters to the fact row", async () => {
    const inserted: Array<{ table: string; values: Array<Record<string, unknown>> }> = [];
    const touched: Array<Record<string, unknown>> = [];
    const clickhouse = {
      insert: async (call: { table: string; values: Array<Record<string, unknown>> }) => {
        inserted.push(call);
      },
    };
    const resolver = {
      resolveForIngest: () => ({ installationId: "installation-1", applicationId: "application-1" }),
      touchOnIngest: async (_id: string, facts: Record<string, unknown>) => {
        touched.push(facts);
      },
    };
    const service = new BackendMonitorService(clickhouse as never, resolver as never);

    await service.ingest({ id: "installation-1" } as never, {
      env: "prod",
      instanceId: "host-1",
      appVersion: "1.2.3",
      runtime: "newbie",
      droppedEvents: 3,
      failedBatches: 1,
      errors: [
        {
          requestId: "req-1",
          type: "Error",
          message: "outer",
          cause: "Error: inner",
          occurredAt: new Date().toISOString(),
        },
      ],
    });

    assert.deepEqual(touched, [
      {
        env: "prod",
        appVersion: "1.2.3",
        instanceId: "host-1",
        runtime: "newbie",
        droppedEvents: 3,
        failedBatches: 1,
      },
    ]);
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].table, "backend_monitor_error_logs");
    assert.equal(inserted[0].values[0].application_id, "application-1");
    assert.equal(inserted[0].values[0].cause, "Error: inner");
  });
});
