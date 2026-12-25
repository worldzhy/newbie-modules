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
      limit: 20,
      offset: 0,
    });
  });
});
