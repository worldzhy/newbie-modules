import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PenetrationTestingRunService } from "./penetration-testing-run.service";

function harness(activeStandardKeys: string[] = []) {
  const opened: Record<string, unknown>[] = [];
  const runner = {
    open: async (input: Record<string, unknown>) => {
      opened.push(input);
      return { id: "run-1" };
    },
    execute: async () => undefined,
  };
  const prisma = {
    evaluationRun: {
      findMany: async () => activeStandardKeys.map((_, index) => ({ ruleSetVersionId: `version-${index}` })),
    },
    evaluationRuleSetVersion: {
      findMany: async () => activeStandardKeys.map((standardKey) => ({ standardKey })),
    },
    penetrationTestingExecution: { updateMany: async () => ({ count: 0 }) },
  };
  const admitted = {
    configurationId: "configuration-1",
    snapshot: {
      allowedCidrs: ["93.184.216.0/24"],
      findingId: "finding-1",
      attackClass: "sql-injection",
    },
  };
  const configurations = {
    requireForRun: async (_subjectId: string, _level: string, _inputs: Record<string, unknown>) => admitted,
  };
  const runs = {
    findById: async () => ({
      id: "run-1",
      subjectId: "subject-1",
      ruleSetVersionId: "rules-1",
      status: "SUCCEEDED",
      judgmentConfig: {
        standardKey: "exploit-verification",
        auditId: "audit-secret",
        configurationId: "configuration-1",
        configurationSnapshot: {
          allowedCidrs: ["93.184.216.0/24"],
          findingId: "finding-1",
          attackClass: "sql-injection",
        },
      },
    }),
  };
  const criteria = { getVersion: async () => ({ standardKey: "exploit-verification", version: "v1" }) };
  const service = new PenetrationTestingRunService(
    runner as never,
    prisma as never,
    { resolve: async () => undefined, raise: async () => undefined } as never,
    configurations as never,
    runs as never,
    criteria as never,
    {} as never,
    {} as never,
  );
  return { service, opened };
}

describe("penetration-testing run snapshots", () => {
  it("persists a server-generated level snapshot and only the audit actor from the session", async () => {
    const { service, opened } = harness();
    const result = await service.startRun({
      subjectId: "subject-1",
      level: "L3",
      findingId: "finding-1",
      attackClass: "sql-injection",
      requestedBy: "user-1",
    });
    assert.deepEqual(result, { runId: "run-1" });
    assert.equal(opened.length, 1);
    assert.equal(opened[0].requestedBy, "user-1");
    const config = opened[0].judgmentConfig as Record<string, unknown>;
    assert.equal(config.standardKey, "exploit-verification");
    assert.equal(config.configurationId, "configuration-1");
    assert.deepEqual(config.configurationSnapshot, {
      allowedCidrs: ["93.184.216.0/24"],
      findingId: "finding-1",
      attackClass: "sql-injection",
    });
    assert.equal("version" in config, false);
    assert.equal("judgmentConfig" in config.configurationSnapshot, false);
  });

  it("exposes the immutable snapshot without leaking the internal run config", async () => {
    const { service } = harness();
    const run = await service.getRun("run-1");
    assert.equal(run.configurationId, "configuration-1");
    assert.deepEqual(run.configurationSnapshot, {
      allowedCidrs: ["93.184.216.0/24"],
      findingId: "finding-1",
      attackClass: "sql-injection",
    });
    assert.equal("judgmentConfig" in run, false);
    assert.equal("auditId" in run, false);
  });

  it("refuses a scan while an L4 run is active", async () => {
    const { service, opened } = harness(["destructive-testing"]);
    await assert.rejects(service.startRun({ subjectId: "subject-1", level: "L3" }), /ACTIVE_RUN_CONFLICT/);
    assert.equal(opened.length, 0);
  });
});
