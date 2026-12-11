import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PenetrationTestingConfigurationService, normalizeCidrs } from "./penetration-testing-configuration.service";

const now = new Date("2026-12-11T03:00:00.000Z");

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "configuration-l1",
    subjectId: "subject-1",
    level: "L1",
    allowedCidrs: ["93.184.216.0/24"],
    findingId: null,
    attackClass: null,
    maintenanceWindow: null,
    playbookId: null,
    testObjectId: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function harness(initialRows: ReturnType<typeof row>[] = []) {
  const rows = [...initialRows];
  let currentReads = 0;
  let upserts = 0;
  const prisma = {
    penetrationTestingConfiguration: {
      findMany: async ({ where }: { where: { subjectId: string } }) =>
        rows.filter((candidate) => candidate.subjectId === where.subjectId),
      findUnique: async () => {
        currentReads += 1;
        return rows[0] ?? null;
      },
      upsert: async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        upserts += 1;
        const next = row({ ...create, ...update, id: "configuration-l1", createdAt: now, updatedAt: now });
        rows.splice(0, rows.length, next);
        return next;
      },
    },
    penetrationTestingTarget: {
      findUnique: async () => ({ environment: "NON_PRODUCTION", verificationStatus: "VERIFIED", isActive: true }),
    },
    evaluationFinding: { findFirst: async () => ({ id: "finding-1" }) },
    penetrationTestingExecution: { findFirst: async () => null },
  };
  const testObjects = { findUsable: async () => null };
  return {
    service: new PenetrationTestingConfigurationService(prisma as never, testObjects as never),
    currentReads: () => currentReads,
    upserts: () => upserts,
  };
}

describe("penetration-testing current configurations", () => {
  it("returns all four levels and marks missing rows explicitly", async () => {
    const { service } = harness([row()]);
    const states = await service.list("subject-1");
    assert.deepEqual(
      states.map((state) => state.level),
      ["L1", "L2", "L3", "L4"],
    );
    assert.equal(states[0].isReady, true);
    assert.equal(states[1].id, null);
    assert.equal(states[1].updatedAt, null);
    assert.equal(states[1].issue, "CONFIGURATION_MISSING");
  });

  it("upserts one closed level union and rejects fields belonging to another level", async () => {
    const { service, upserts } = harness();
    const saved = await service.save("subject-1", "L3", {
      allowedCidrs: ["93.184.216.34"],
      findingId: "finding-1",
      attackClass: "sql-injection",
    });
    assert.equal(upserts(), 1);
    assert.equal(saved.findingId, "finding-1");
    assert.equal(saved.attackClass, "sql-injection");
    assert.equal(saved.maintenanceWindow, undefined);

    await assert.rejects(
      service.save("subject-1", "L1", { allowedCidrs: [], findingId: "finding-1" }),
      /only valid for L3/,
    );
    await assert.rejects(
      service.save("subject-1", "L4", { allowedCidrs: [], playbookId: "sqli-write-proof" }),
      /requires maintenanceWindow, playbookId and testObjectId/,
    );
  });

  it("validates an execution snapshot without reading the current configuration", async () => {
    const { service, currentReads } = harness([row({ allowedCidrs: ["198.51.100.0/24"] })]);
    const snapshot = await service.assertSnapshotForExecution("subject-1", "L1", "configuration-l1", {
      allowedCidrs: ["93.184.216.0/24"],
    });
    assert.deepEqual(snapshot, { allowedCidrs: ["93.184.216.0/24"] });
    assert.equal(currentReads(), 0);
  });

  it("normalizes CIDR syntax and rejects malformed ranges", () => {
    assert.deepEqual(normalizeCidrs([" 93.184.216.0/24 ", "93.184.216.0/24"]), ["93.184.216.0/24"]);
    assert.throws(() => normalizeCidrs(["example.com"]), /not a valid IPv4 or IPv6 CIDR/);
    assert.throws(() => normalizeCidrs(["10.0.0.0/33"]), /prefix of 0-32/);
  });
});
