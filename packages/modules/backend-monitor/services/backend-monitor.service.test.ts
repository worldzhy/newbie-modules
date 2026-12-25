import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BackendMonitorService } from "./backend-monitor.service";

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
    assert.equal(inserted[0].values[0].installation_id, "installation-1");
    assert.equal(inserted[0].values[0].cause, "Error: inner");
  });
});
