import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";

import { BackendMonitorService } from "./backend-monitor.service";
import type { BackendMonitorConcernEventDto } from "../backend-monitor.dto";
import type { BackendMonitorConcernContext } from "../ports/concern-sink";

function concernService(sink?: {
  handle: (event: BackendMonitorConcernEventDto, context: BackendMonitorConcernContext) => Promise<void> | void;
}) {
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
  const service = new BackendMonitorService(clickhouse as never, resolver as never, sink as never);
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

  it("accepts a concern-only batch and ignores it when no sink is bound", async () => {
    const { service, inserted } = concernService();

    await service.ingest({ id: "installation-1" } as never, {
      concerns: [{ key: "order.payment.failed", state: "firing", severity: "medium" }],
    });

    assert.equal(inserted.length, 0);
  });

  it("forwards concerns in order with the batch context, isolates failures, and keeps ClickHouse rows", async () => {
    const seen: Array<{ key: string; context: BackendMonitorConcernContext }> = [];
    const { service, inserted } = concernService({
      handle: async (event, context) => {
        seen.push({ key: event.key, context });
        if (event.key === "order.a.failed") {
          throw new Error("catalog down");
        }
      },
    });

    await service.ingest({ id: "installation-1" } as never, {
      env: "prod",
      instanceId: "host-1",
      appVersion: "1.2.3",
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
      concerns: [
        { key: "order.a.failed", state: "firing", severity: "high" },
        { key: "order.b.failed", state: "resolved" },
      ],
    });

    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].table, "backend_monitor_request_logs");
    assert.deepEqual(
      seen.map((entry) => entry.key),
      ["order.a.failed", "order.b.failed"],
    );
    assert.deepEqual(seen[0].context, {
      applicationId: "application-1",
      installationId: "installation-1",
      env: "prod",
      instanceId: "host-1",
      appVersion: "1.2.3",
    });
  });

  it("rejects an empty batch across requests, errors and concerns", async () => {
    const { service } = concernService();
    await assert.rejects(
      service.ingest({ id: "installation-1" } as never, {}),
      (error: unknown) => error instanceof BadRequestException && error.message.includes("concerns"),
    );
  });

  it("rejects a concerns array beyond the batch limit", async () => {
    const { service } = concernService();
    const concerns = Array.from({ length: 501 }, (_, index) => ({ key: `a.${index}` }));
    await assert.rejects(service.ingest({ id: "installation-1" } as never, { concerns }), PayloadTooLargeException);
  });
});
