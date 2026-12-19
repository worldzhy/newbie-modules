import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  PenetrationTestingConfigurationService,
  normalizeCidrs,
  normalizeConfigurationSnapshot,
} from "./penetration-testing-configuration.service";

const now = new Date("2026-12-11T03:00:00.000Z");

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "configuration-1",
    subjectId: "subject-1",
    allowedCidrs: ["93.184.216.0/24"],
    maintenanceWindow: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function harness(
  options: {
    rows?: ReturnType<typeof row>[];
    levels?: string[];
    window?: unknown;
    finding?: Record<string, unknown> | null;
  } = {},
) {
  const rows = [...(options.rows ?? [row()])];
  let scopeReads = 0;
  let upserts = 0;
  const prisma = {
    penetrationTestingConfiguration: {
      findUnique: async ({ where }: { where: { subjectId: string } }) => {
        scopeReads += 1;
        return rows.find((candidate) => candidate.subjectId === where.subjectId) ?? null;
      },
      upsert: async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        upserts += 1;
        const next = row({ ...create, ...update, id: "configuration-1", createdAt: now, updatedAt: now });
        rows.splice(0, rows.length, next);
        return next;
      },
    },
    penetrationTestingTarget: {
      findUnique: async () => ({ environment: "NON_PRODUCTION", verificationStatus: "VERIFIED", isActive: true }),
    },
    evaluationFinding: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        options.finding === null
          ? null
          : {
              id: where.id,
              standardKey: "vulnerability-scan",
              criterionKey: "injection",
              metadata: {
                verificationTarget: { url: "https://example.com/login", method: "POST", parameter: "q" },
              },
              ...(options.finding ?? {}),
            },
    },
    penetrationTestingExecution: { findFirst: async () => null },
  };
  const testObjects = { findUsable: async () => null };
  const runner = { levels: () => (options.levels ?? ["L1", "L4"]) as never };
  return {
    service: new PenetrationTestingConfigurationService(prisma as never, testObjects as never, runner as never),
    scopeReads: () => scopeReads,
    upserts: () => upserts,
  };
}

describe("penetration-testing execution scope", () => {
  it("projects one saved scope into four level readiness entries", async () => {
    const { service } = harness();
    const state = await service.read("subject-1");
    assert.equal(state.configuration?.id, "configuration-1");
    assert.deepEqual(
      state.levels.map((level) => [level.level, level.isReady, level.issue]),
      [
        ["L1", true, null],
        ["L2", false, "LEVEL_NOT_SUPPORTED (L2)"],
        ["L3", false, "LEVEL_NOT_SUPPORTED (L3)"],
        ["L4", false, "L4_MAINTENANCE_WINDOW_MISSING"],
      ],
    );
  });

  it("reports the whole target as missing while no scope is saved", async () => {
    const { service } = harness({ rows: [] });
    const state = await service.read("subject-1");
    assert.equal(state.configuration, null);
    assert.deepEqual(
      state.levels.map((level) => level.issue),
      ["CONFIGURATION_MISSING", "CONFIGURATION_MISSING", "CONFIGURATION_MISSING", "CONFIGURATION_MISSING"],
    );
  });

  it("upserts one scope row and validates the CIDR list and the daily window", async () => {
    const { service, upserts } = harness();
    const state = await service.saveScope("subject-1", {
      allowedCidrs: [" 93.184.216.0/24 ", "93.184.216.0/24"],
      maintenanceWindow: { startTime: "02:00", endTime: "04:00", timezone: "Asia/Shanghai" },
    });
    assert.equal(upserts(), 1);
    assert.deepEqual(state.configuration?.allowedCidrs, ["93.184.216.0/24"]);
    assert.deepEqual(state.configuration?.maintenanceWindow, {
      startTime: "02:00",
      endTime: "04:00",
      timezone: "Asia/Shanghai",
    });

    await assert.rejects(
      service.saveScope("subject-1", { allowedCidrs: ["example.com"] }),
      /not a valid IPv4 or IPv6 CIDR/,
    );
    await assert.rejects(
      service.saveScope("subject-1", {
        allowedCidrs: [],
        maintenanceWindow: { startTime: "04:00", endTime: "04:00", timezone: "UTC" },
      }),
      /must differ from startTime/,
    );
    await assert.rejects(
      service.saveScope("subject-1", {
        allowedCidrs: [],
        maintenanceWindow: { startTime: "02:00", endTime: "04:00", timezone: "Not/AZone" },
      }),
      /not a known IANA time zone/,
    );
  });

  it("admits a run from the scope plus the level inputs and refuses the other levels' fields", async () => {
    const { service } = harness({ levels: ["L1", "L3"] });
    const admitted = await service.requireForRun("subject-1", "L3", {
      findingId: "finding-1",
      attackClass: "sql-injection",
    });
    assert.equal(admitted.configurationId, "configuration-1");
    assert.deepEqual(admitted.snapshot, {
      allowedCidrs: ["93.184.216.0/24"],
      findingId: "finding-1",
      attackClass: "sql-injection",
      findingLocation: { url: "https://example.com/login", method: "POST", parameter: "q" },
    });

    await assert.rejects(service.requireForRun("subject-1", "L1", { findingId: "finding-1" }), /only valid for L3/);
    await assert.rejects(
      service.requireForRun("subject-1", "L3", { findingId: "finding-1", attackClass: "not-a-class" }),
      /L3_ATTACK_CLASS_UNKNOWN/,
    );
    await assert.rejects(harness().service.requireForRun("subject-1", "L2", {}), /LEVEL_NOT_SUPPORTED/);
  });

  it("refuses an L3 finding whose criterion does not map to the chosen attack class", async () => {
    const { service } = harness({
      levels: ["L3"],
      finding: { standardKey: "vulnerability-scan", criterionKey: "injection" },
    });
    await assert.rejects(
      service.requireForRun("subject-1", "L3", { findingId: "finding-1", attackClass: "unrestricted-file-upload" }),
      /L3_ATTACK_CLASS_MISMATCH/,
    );
  });

  it("refuses an L3 finding without a verifiable location in its metadata", async () => {
    const { service } = harness({
      levels: ["L3"],
      finding: { standardKey: "vulnerability-scan", criterionKey: "injection", metadata: { engine: "nuclei" } },
    });
    await assert.rejects(
      service.requireForRun("subject-1", "L3", { findingId: "finding-1", attackClass: "sql-injection" }),
      /L3_FINDING_NOT_VERIFIABLE/,
    );

    const malformed = harness({
      levels: ["L3"],
      finding: {
        standardKey: "vulnerability-scan",
        criterionKey: "injection",
        metadata: { verificationTarget: { url: "not-a-url" } },
      },
    });
    await assert.rejects(
      malformed.service.requireForRun("subject-1", "L3", { findingId: "finding-1", attackClass: "sql-injection" }),
      /L3_FINDING_NOT_VERIFIABLE/,
    );
  });

  it("refuses to admit a run without a saved scope", async () => {
    const { service } = harness({ rows: [] });
    await assert.rejects(service.requireForRun("subject-1", "L1", {}), /CONFIGURATION_MISSING/);
  });

  it("validates an execution snapshot without reading the current scope", async () => {
    const { service, scopeReads } = harness({ levels: ["L1"] });
    const snapshot = await service.assertSnapshotForExecution("subject-1", "L1", "configuration-1", {
      allowedCidrs: ["93.184.216.0/24"],
    });
    assert.deepEqual(snapshot, { allowedCidrs: ["93.184.216.0/24"] });
    assert.equal(scopeReads(), 0);
  });

  it("revalidates a frozen L3 snapshot and keeps the location off other levels", async () => {
    const { service } = harness({ levels: ["L1", "L3"] });
    const snapshot = await service.assertSnapshotForExecution("subject-1", "L3", "configuration-1", {
      allowedCidrs: ["93.184.216.0/24"],
      findingId: "finding-1",
      attackClass: "sql-injection",
      findingLocation: { url: "https://example.com/login?q=" },
    });
    assert.deepEqual(snapshot.findingLocation, { url: "https://example.com/login?q=" });
    assert.throws(
      () =>
        normalizeConfigurationSnapshot("L1", {
          allowedCidrs: [],
          findingLocation: { url: "https://example.com/login" },
        }),
      /only valid for L3/,
    );
  });

  it("normalizes CIDR syntax and rejects malformed ranges", () => {
    assert.deepEqual(normalizeCidrs([" 93.184.216.0/24 ", "93.184.216.0/24"]), ["93.184.216.0/24"]);
    assert.throws(() => normalizeCidrs(["example.com"]), /not a valid IPv4 or IPv6 CIDR/);
    assert.throws(() => normalizeCidrs(["10.0.0.0/33"]), /prefix of 0-32/);
    assert.deepEqual(normalizeConfigurationSnapshot("L1", { allowedCidrs: [] }), { allowedCidrs: [] });
  });
});
