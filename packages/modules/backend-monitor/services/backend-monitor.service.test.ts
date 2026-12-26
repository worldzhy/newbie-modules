import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";

import { BackendMonitorService } from "./backend-monitor.service";

function createService() {
  const inserted: Array<{ table: string; values: Array<Record<string, unknown>> }> = [];
  const clickhouse = {
    insert: async (call: { table: string; values: Array<Record<string, unknown>> }) => {
      inserted.push(call);
    },
  };
  const resolver = {
    resolveForIngest: () => ({ installationId: "installation-1", applicationId: "application-1" }),
    touchOnIngest: async () => undefined,
  };
  const service = new BackendMonitorService(clickhouse as never, resolver as never);
  return { service, inserted };
}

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

  it("stores concern events in backend_monitor_concern_events with batch context and order", async () => {
    const { service, inserted } = createService();

    await service.ingest({ id: "installation-1" } as never, {
      env: "prod",
      instanceId: "host-1",
      appVersion: "1.2.3",
      concerns: [
        {
          key: "order.payment.failed",
          state: "firing",
          severity: "high",
          message: "gateway timeout",
          data: { orderId: "o-1" },
        },
        { key: "order.payment.failed", state: "resolved" },
      ],
    });

    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].table, "backend_monitor_concern_events");
    const [firing, resolved] = inserted[0].values;
    assert.equal(firing.application_id, "application-1");
    assert.equal(firing.installation_id, "installation-1");
    assert.equal(firing.key, "order.payment.failed");
    assert.equal(firing.state, "firing");
    assert.equal(firing.severity, "high");
    assert.equal(firing.message, "gateway timeout");
    assert.equal(firing.data, JSON.stringify({ orderId: "o-1" }));
    assert.equal(firing.env, "prod");
    assert.equal(firing.instance_id, "host-1");
    assert.equal(firing.app_version, "1.2.3");
    assert.equal(firing.event_index, 0);
    assert.equal(typeof firing.occurred_at, "string");

    assert.equal(resolved.state, "resolved");
    assert.equal(resolved.severity, "");
    assert.equal(resolved.message, "");
    assert.equal(resolved.data, "");
    assert.equal(resolved.event_index, 1);
  });

  it("stores requests and concerns in their own tables in one batch", async () => {
    const { service, inserted } = createService();

    await service.ingest({ id: "installation-1" } as never, {
      requests: [
        {
          requestId: "req-1",
          route: "/orders",
          path: "/orders",
          method: "GET",
          statusCode: 200,
          requestAt: new Date().toISOString(),
          responseAt: new Date().toISOString(),
        },
      ],
      concerns: [{ key: "order.b.failed", state: "firing" }],
    });

    assert.deepEqual(
      inserted.map((call) => call.table),
      ["backend_monitor_request_logs", "backend_monitor_concern_events"],
    );
    assert.equal(inserted[1].values[0].state, "firing");
  });

  it("rejects an empty batch across requests, errors and concerns", async () => {
    const { service } = createService();
    await assert.rejects(
      service.ingest({ id: "installation-1" } as never, {}),
      (error: unknown) => error instanceof BadRequestException && error.message.includes("concerns"),
    );
  });

  it("rejects a concerns array beyond the batch limit", async () => {
    const { service } = createService();
    const concerns = Array.from({ length: 501 }, (_, index) => ({ key: `a.${index}` }));
    await assert.rejects(service.ingest({ id: "installation-1" } as never, { concerns }), PayloadTooLargeException);
  });
});
