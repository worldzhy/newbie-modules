import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PenetrationTestingEvidenceProvider } from "./penetration-testing-evidence.provider";

const material = {
  origin: "https://example.com",
  isActive: true,
  verificationStatus: "VERIFIED",
  skipVerification: false,
  environment: "NON_PRODUCTION",
  ports: [],
  targetPaths: {},
};

const executionSnapshot = {
  host: "example.com",
  resolvedIps: ["93.184.216.34"],
  ports: [443],
  resolvedAt: "2026-12-20T00:00:00.000Z",
  proxyPolicyId: "default",
  engineVersions: {},
};

function harness() {
  const queries: Record<string, unknown>[] = [];
  const recorded: Record<string, unknown>[] = [];
  const prisma = {
    evaluationRun: {
      findFirst: async (args: Record<string, unknown>) => {
        queries.push(args);
        return { id: "run-7" };
      },
    },
  };
  const targets = { material: async () => material };
  const configurations = { assertSnapshotForExecution: async () => ({ allowedCidrs: [] }) };
  const executions = {
    record: async (input: Record<string, unknown>) => {
      recorded.push(input);
    },
    finish: async () => undefined,
  };
  const scanner = {
    scan: async () => ({
      execution: { snapshot: executionSnapshot, engineVersions: {}, requestCount: 1, outcome: "SUCCEEDED" },
      observations: [],
      findings: [],
    }),
  };
  const provider = new PenetrationTestingEvidenceProvider(
    prisma as never,
    targets as never,
    configurations as never,
    {} as never,
    executions as never,
    scanner as never,
    null,
  );
  return { provider, queries, recorded };
}

describe("penetration-testing evidence provider", () => {
  it("binds the execution snapshot to the run that carries its own auditId (ADR-087)", async () => {
    const { provider, queries, recorded } = harness();
    await provider.collect({ id: "subject-1" } as never, { id: "version-1", standardKey: "attack-surface" } as never, {
      auditId: "audit-9",
      configurationId: "configuration-1",
      configurationSnapshot: { allowedCidrs: [] },
    });

    assert.deepEqual((queries[0] as { where: unknown }).where, {
      subjectId: "subject-1",
      judgmentConfig: { path: ["auditId"], equals: "audit-9" },
    });
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].runId, "run-7");
    assert.equal(recorded[0].auditId, "audit-9");
  });

  it("refuses to write an execution row when no run carries the auditId", async () => {
    const missing = new PenetrationTestingEvidenceProvider(
      { evaluationRun: { findFirst: async () => null } } as never,
      { material: async () => material } as never,
      { assertSnapshotForExecution: async () => ({ allowedCidrs: [] }) } as never,
      {} as never,
      { record: async () => undefined, finish: async () => undefined } as never,
      { scan: async () => ({}) } as never,
      null,
    );
    await assert.rejects(
      missing.collect({ id: "subject-1" } as never, { id: "version-1", standardKey: "attack-surface" } as never, {
        auditId: "audit-9",
        configurationId: "configuration-1",
        configurationSnapshot: { allowedCidrs: [] },
      }),
      /carries this collection's auditId/,
    );
  });
});
