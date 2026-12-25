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
    attackClasses?: string[];
    window?: unknown;
    finding?: Record<string, unknown> | null;
    l4RecoveryPending?: { startedAt: Date; finishedAt: Date | null } | null;
    activeRuns?: { ruleSetVersionId: string; standardKey: string; auditId?: string }[];
    /** False makes the referenced L4 test object unusable. */
    testObject?: boolean;
  } = {},
) {
  const rows = [...(options.rows ?? [row()])];
  let scopeReads = 0;
  let upserts = 0;
  let findingReads = 0;
  let l4Queries = 0;
  const prisma = {
    penetrationTestingConfiguration: {
      findUnique: async ({ where }: { where: { subjectId?: string; id?: string } }) => {
        scopeReads += 1;
        if (where.id !== undefined) return rows.find((candidate) => candidate.id === where.id) ?? null;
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
      findUnique: async () => ({
        environment: "NON_PRODUCTION",
        verificationStatus: "VERIFIED",
        isActive: true,
        skipVerification: false,
        declaredPorts: [],
      }),
    },
    evaluationSubject: {
      findUnique: async () => ({ subjectKey: "https://example.com" }),
    },
    evaluationFinding: {
      findFirst: async ({ where }: { where: { id: string } }) => {
        findingReads += 1;
        return options.finding === null
          ? null
          : {
              id: where.id,
              standardKey: "vulnerability-scan",
              criterionKey: "injection",
              metadata: {
                verificationTarget: {
                  url: "https://example.com/login",
                  method: "POST",
                  parameter: "q",
                  request: { contentType: "application/x-www-form-urlencoded", fields: { q: "1" } },
                },
              },
              ...(options.finding ?? {}),
            };
      },
    },
    penetrationTestingExecution: {
      findFirst: async () => {
        l4Queries += 1;
        return options.l4RecoveryPending ?? null;
      },
    },
    evaluationRun: {
      findMany: async () =>
        (options.activeRuns ?? []).map((active) => ({
          ruleSetVersionId: active.ruleSetVersionId,
          judgmentConfig: active.auditId ? { auditId: active.auditId } : null,
        })),
    },
    evaluationRuleSetVersion: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        (options.activeRuns ?? [])
          .filter((active) => where.id.in.includes(active.ruleSetVersionId))
          .map((active) => ({ standardKey: active.standardKey })),
    },
  };
  const testObjects = { findUsable: async (id: string) => (options.testObject === false ? null : ({ id } as never)) };
  const runner = {
    levels: () => (options.levels ?? ["L1", "L4"]) as never,
    attackClasses: () =>
      (options.attackClasses ?? ["sql-injection", "stored-xss", "unrestricted-file-upload"]) as never,
  };
  return {
    service: new PenetrationTestingConfigurationService(prisma as never, testObjects as never, runner as never),
    scopeReads: () => scopeReads,
    upserts: () => upserts,
    findingReads: () => findingReads,
    l4Queries: () => l4Queries,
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
      findingLocation: {
        url: "https://example.com/login",
        method: "POST",
        parameter: "q",
        request: { contentType: "application/x-www-form-urlencoded", fields: { q: "1" } },
      },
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

  it("refuses a POST location without a request template and drops a template on GET", async () => {
    const postWithoutTemplate = harness({
      levels: ["L3"],
      finding: {
        standardKey: "vulnerability-scan",
        criterionKey: "injection",
        metadata: {
          verificationTarget: { url: "https://example.com/login", method: "POST", parameter: "q" },
        },
      },
    });
    await assert.rejects(
      postWithoutTemplate.service.requireForRun("subject-1", "L3", {
        findingId: "finding-1",
        attackClass: "sql-injection",
      }),
      /L3_FINDING_NOT_VERIFIABLE/,
    );

    // ADR-094: the same POST coordinate passes once its request template is frozen.
    const postWithTemplate = harness({
      levels: ["L3"],
      finding: {
        standardKey: "vulnerability-scan",
        criterionKey: "injection",
        metadata: {
          verificationTarget: {
            url: "https://example.com/login",
            method: "POST",
            parameter: "q",
            request: { contentType: "application/json", fields: { q: "1" } },
          },
        },
      },
    });
    const admitted = await postWithTemplate.service.requireForRun("subject-1", "L3", {
      findingId: "finding-1",
      attackClass: "sql-injection",
    });
    assert.deepEqual(admitted.snapshot.findingLocation, {
      url: "https://example.com/login",
      method: "POST",
      parameter: "q",
      request: { contentType: "application/json", fields: { q: "1" } },
    });

    // ADR-094: a request template on GET makes the location malformed.
    assert.throws(
      () =>
        normalizeConfigurationSnapshot("L3", {
          allowedCidrs: [],
          findingLocation: {
            url: "https://example.com/login",
            method: "GET",
            request: { contentType: "application/json", fields: { q: "1" } },
          },
        }),
      /findingLocation must be/,
    );
    assert.throws(
      () =>
        normalizeConfigurationSnapshot("L3", {
          allowedCidrs: [],
          findingLocation: {
            url: "https://example.com/login",
            method: "PUT",
            parameter: "file",
          },
        }),
      /findingLocation must be/,
    );
  });

  it("refuses to admit a run without a saved scope", async () => {
    const { service } = harness({ rows: [] });
    await assert.rejects(service.requireForRun("subject-1", "L1", {}), /CONFIGURATION_MISSING/);
  });

  it("validates the frozen snapshot and reads the scope only for its save time", async () => {
    const { service, scopeReads } = harness({ levels: ["L1"] });
    const snapshot = await service.assertSnapshotForExecution(
      "subject-1",
      "L1",
      "configuration-1",
      { allowedCidrs: ["93.184.216.0/24"] },
      "audit-1",
    );
    assert.deepEqual(snapshot, { allowedCidrs: ["93.184.216.0/24"] });
    assert.equal(scopeReads(), 1, "the saved values are not re-read; only its updatedAt is");
  });

  it("refuses execution once the run's execution scope is gone", async () => {
    const { service } = harness({ rows: [] });
    await assert.rejects(
      service.assertSnapshotForExecution(
        "subject-1",
        "L1",
        "configuration-1",
        { allowedCidrs: ["93.184.216.0/24"] },
        "audit-1",
      ),
      /no longer exists for target subject-1/,
    );
  });

  it("revalidates a frozen L3 snapshot and keeps the location off other levels", async () => {
    const { service, findingReads } = harness({ levels: ["L1", "L3"] });
    const snapshot = await service.assertSnapshotForExecution(
      "subject-1",
      "L3",
      "configuration-1",
      {
        allowedCidrs: ["93.184.216.0/24"],
        findingId: "finding-1",
        attackClass: "sql-injection",
        findingLocation: { url: "https://example.com/login?q=" },
      },
      "audit-1",
    );
    assert.deepEqual(snapshot.findingLocation, { url: "https://example.com/login?q=" });
    // The frozen snapshot is the fact; execution never re-reads the finding row (ADR-085 D5).
    assert.equal(findingReads(), 0);
    assert.throws(
      () =>
        normalizeConfigurationSnapshot("L1", {
          allowedCidrs: [],
          findingLocation: { url: "https://example.com/login" },
        }),
      /only valid for L3/,
    );
  });

  it("refuses an L3 snapshot whose class this deployment cannot execute", async () => {
    const { service } = harness({ levels: ["L3"], attackClasses: ["sql-injection"] });
    await assert.rejects(
      service.requireForRun("subject-1", "L3", { findingId: "finding-1", attackClass: "stored-xss" }),
      /L3_ATTACK_CLASS_NOT_SUPPORTED/,
    );
  });

  it("reports L3 unready when the deployment declares no attack class", async () => {
    const { service } = harness({ levels: ["L1", "L3"], attackClasses: [] });
    const state = await service.read("subject-1");
    const l3 = state.levels.find((level) => level.level === "L3");
    assert.equal(l3?.isReady, false);
    assert.equal(l3?.issue, "L3_ATTACK_CLASS_NOT_SUPPORTED (no executable attack class)");
  });

  it("keeps L4 paused until the scope is saved after the last unverified completion", async () => {
    const rows = [row({ maintenanceWindow: { startTime: "00:00", endTime: "23:59", timezone: "UTC" } })];
    const pending = { startedAt: new Date(now.getTime() - 3_600_000), finishedAt: new Date(now.getTime() + 60_000) };
    const { service, l4Queries } = harness({ rows, l4RecoveryPending: pending });
    await assert.rejects(
      service.requireForRun("subject-1", "L4", { playbookId: "sqli-write-proof", testObjectId: "object-1" }),
      /L4_CLEANUP_PENDING_RECOVERY/,
    );
    assert.equal(l4Queries(), 1);

    const unfinished = { startedAt: new Date(now.getTime() + 60_000), finishedAt: null };
    const second = harness({ rows, l4RecoveryPending: unfinished });
    await assert.rejects(
      second.service.requireForRun("subject-1", "L4", { playbookId: "sqli-write-proof", testObjectId: "object-1" }),
      /L4_CLEANUP_PENDING_RECOVERY/,
    );
  });

  it("normalizes CIDR syntax and rejects malformed ranges", () => {
    assert.deepEqual(normalizeCidrs([" 93.184.216.0/24 ", "93.184.216.0/24"]), ["93.184.216.0/24"]);
    assert.throws(() => normalizeCidrs(["example.com"]), /not a valid IPv4 or IPv6 CIDR/);
    assert.throws(() => normalizeCidrs(["10.0.0.0/33"]), /prefix of 0-32/);
    assert.deepEqual(normalizeConfigurationSnapshot("L1", { allowedCidrs: [] }), { allowedCidrs: [] });
  });
});

// --- cross-level mutex and execution-time enforcement (ADR-090) -------------

const L4_WINDOW = { startTime: "00:00", endTime: "23:59", timezone: "UTC" };
const L4_INPUTS = { playbookId: "sqli-write-proof", testObjectId: "object-1" };

describe("penetration-testing active-run mutex", () => {
  it("refuses a lower level while L4 is active", async () => {
    const { service } = harness({
      levels: ["L1", "L3"],
      activeRuns: [{ ruleSetVersionId: "version-l4", standardKey: "destructive-testing" }],
    });
    await assert.rejects(
      service.requireForRun("subject-1", "L3", { findingId: "finding-1", attackClass: "sql-injection" }),
      /ACTIVE_RUN_CONFLICT \(destructive-testing\)/,
    );
  });

  it("refuses L4 while any other run is active", async () => {
    const { service } = harness({
      rows: [row({ maintenanceWindow: L4_WINDOW })],
      levels: ["L4"],
      activeRuns: [{ ruleSetVersionId: "version-l1", standardKey: "attack-surface" }],
    });
    await assert.rejects(service.requireForRun("subject-1", "L4", L4_INPUTS), /ACTIVE_RUN_CONFLICT \(attack-surface\)/);
  });

  it("admits again once no other run is active", async () => {
    const { service } = harness({ rows: [row({ maintenanceWindow: L4_WINDOW })], levels: ["L4"] });
    const admitted = await service.requireForRun("subject-1", "L4", L4_INPUTS);
    assert.equal(admitted.configurationId, "configuration-1");
  });

  it("re-checks the mutex at execution and ignores the run asking", async () => {
    const frozen = { allowedCidrs: ["93.184.216.0/24"] };
    const self = harness({
      levels: ["L1"],
      activeRuns: [{ ruleSetVersionId: "version-l1", standardKey: "attack-surface", auditId: "audit-1" }],
    });
    assert.deepEqual(
      await self.service.assertSnapshotForExecution("subject-1", "L1", "configuration-1", frozen, "audit-1"),
      frozen,
    );

    const other = harness({
      levels: ["L1"],
      activeRuns: [{ ruleSetVersionId: "version-l4", standardKey: "destructive-testing", auditId: "audit-2" }],
    });
    await assert.rejects(
      other.service.assertSnapshotForExecution("subject-1", "L1", "configuration-1", frozen, "audit-1"),
      /ACTIVE_RUN_CONFLICT \(destructive-testing\)/,
    );
  });

  it("re-checks L4 cleanup recovery at execution", async () => {
    const pending = { startedAt: new Date(now.getTime() + 60_000), finishedAt: null };
    const { service } = harness({
      rows: [row({ maintenanceWindow: L4_WINDOW })],
      levels: ["L4"],
      l4RecoveryPending: pending,
    });
    await assert.rejects(
      service.assertSnapshotForExecution(
        "subject-1",
        "L4",
        "configuration-1",
        {
          allowedCidrs: ["93.184.216.0/24"],
          maintenanceWindow: L4_WINDOW,
          ...L4_INPUTS,
        },
        "audit-1",
      ),
      /L4_CLEANUP_PENDING_RECOVERY/,
    );
  });
});
