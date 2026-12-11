import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  evaluatePenetrationTestingGate,
  insideMaintenanceWindow,
  type PenetrationTestingConfigurationGateRecord,
  type PenetrationTestingGateInput,
} from "./penetration-testing-gate";
import type { PenetrationTestingTestObjectRecord } from "../assets/penetration-testing-test-object.service";

const now = new Date("2026-11-21T03:00:00.000Z");
const target = { environment: "NON_PRODUCTION", verificationStatus: "VERIFIED", isActive: true };
const maintenanceWindow = {
  start: "2026-11-21T02:00:00.000Z",
  end: "2026-11-21T04:00:00.000Z",
  timezone: "UTC",
};

function configuration(
  overrides: Partial<PenetrationTestingConfigurationGateRecord> = {},
): PenetrationTestingConfigurationGateRecord {
  return {
    id: "configuration-1",
    subjectId: "subject-1",
    level: "L4",
    allowedCidrs: ["93.184.216.0/24"],
    maintenanceWindow,
    playbookId: "sqli-write-proof",
    testObjectId: "object-1",
    updatedAt: now,
    ...overrides,
  };
}

function testObject(overrides: Partial<PenetrationTestingTestObjectRecord> = {}): PenetrationTestingTestObjectRecord {
  return {
    id: "object-1",
    subjectId: "subject-1",
    kind: "RECORD",
    locator: { table: "orders", id: "42" },
    cleanupLocator: null,
    disposable: true,
    createdBy: "alice",
    expiresAt: new Date("2026-11-22T00:00:00.000Z"),
    ...overrides,
  };
}

function input(overrides: Partial<PenetrationTestingGateInput> = {}): PenetrationTestingGateInput {
  return {
    subjectId: "subject-1",
    level: "L4",
    target,
    configuration: configuration(),
    findingExists: false,
    testObject: testObject(),
    lastL4CleanupFailedAt: null,
    now,
    forRun: true,
    ...overrides,
  };
}

describe("penetration-testing gate", () => {
  it("fails closed for inactive, unverified or missing target configuration", () => {
    for (const [candidate, reason] of [
      [input({ target: { ...target, isActive: false } }), "TARGET_NOT_ACTIVE"],
      [input({ target: { ...target, verificationStatus: "PENDING" } }), "TARGET_NOT_VERIFIED"],
      [input({ configuration: null }), "CONFIGURATION_MISSING"],
    ] as const) {
      const decision = evaluatePenetrationTestingGate(candidate);
      assert.equal(decision.ok, false);
      if (!decision.ok) assert.equal(decision.reason, reason);
    }
  });

  it("binds the configuration to the requested subject and level", () => {
    const otherSubject = evaluatePenetrationTestingGate(input({ subjectId: "subject-2" }));
    assert.equal(otherSubject.ok, false);
    if (!otherSubject.ok) assert.equal(otherSubject.reason, "CONFIGURATION_SUBJECT_MISMATCH");

    const otherLevel = evaluatePenetrationTestingGate(
      input({ level: "L1", configuration: configuration({ level: "L1" }) }),
    );
    assert.equal(otherLevel.ok, true);

    const mismatch = evaluatePenetrationTestingGate(
      input({ level: "L2", configuration: configuration({ level: "L1" }) }),
    );
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.reason, "CONFIGURATION_LEVEL_MISMATCH");
  });

  it("requires an L3 finding on the subject and a known attack class", () => {
    const l3 = configuration({ level: "L3", findingId: "finding-1", attackClass: "sql-injection" });
    const missingFinding = evaluatePenetrationTestingGate(
      input({ level: "L3", configuration: l3, testObject: null, findingExists: false }),
    );
    assert.equal(missingFinding.ok, false);
    if (!missingFinding.ok) assert.equal(missingFinding.reason, "L3_FINDING_NOT_FOUND");

    const unknownClass = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({ ...l3, attackClass: "unknown" }),
        testObject: null,
        findingExists: true,
      }),
    );
    assert.equal(unknownClass.ok, false);
    if (!unknownClass.ok) assert.equal(unknownClass.reason, "L3_ATTACK_CLASS_UNKNOWN");

    const valid = evaluatePenetrationTestingGate(
      input({ level: "L3", configuration: l3, testObject: null, findingExists: true }),
    );
    assert.equal(valid.ok, true);
  });

  it("allows settings to store a future L4 window but refuses dispatch outside it", () => {
    const future = configuration({
      maintenanceWindow: {
        start: "2026-11-21T05:00:00.000Z",
        end: "2026-11-21T06:00:00.000Z",
        timezone: "UTC",
      },
    });
    assert.equal(evaluatePenetrationTestingGate(input({ configuration: future, forRun: false })).ok, true);
    const dispatch = evaluatePenetrationTestingGate(input({ configuration: future }));
    assert.equal(dispatch.ok, false);
    if (!dispatch.ok) assert.equal(dispatch.reason, "L4_OUTSIDE_MAINTENANCE_WINDOW");
  });

  it("refuses L4 outside a non-production target", () => {
    const decision = evaluatePenetrationTestingGate(input({ target: { ...target, environment: "PRODUCTION" } }));
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.reason, "L4_ENVIRONMENT_NOT_ALLOWED");
  });

  it("requires a registered playbook and a usable test object", () => {
    const unknownPlaybook = evaluatePenetrationTestingGate(
      input({ configuration: configuration({ playbookId: "unknown" }) }),
    );
    assert.equal(unknownPlaybook.ok, false);
    if (!unknownPlaybook.ok) assert.equal(unknownPlaybook.reason, "PLAYBOOK_UNKNOWN");

    const missingObject = evaluatePenetrationTestingGate(input({ testObject: null }));
    assert.equal(missingObject.ok, false);
    if (!missingObject.ok) assert.equal(missingObject.reason, "TEST_OBJECT_MISSING");

    const valid = evaluatePenetrationTestingGate(input());
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.playbookId, "sqli-write-proof");
      assert.equal(valid.testObject?.id, "object-1");
    }
  });

  it("keeps L4 paused after failed cleanup until the current configuration is saved again", () => {
    const failedAt = new Date("2026-11-21T02:30:00.000Z");
    const paused = evaluatePenetrationTestingGate(
      input({
        configuration: configuration({ updatedAt: new Date("2026-11-21T02:00:00.000Z") }),
        lastL4CleanupFailedAt: failedAt,
      }),
    );
    assert.equal(paused.ok, false);
    if (!paused.ok) assert.equal(paused.reason, "L4_CLEANUP_PENDING_RECOVERY");

    const recovered = evaluatePenetrationTestingGate(
      input({
        configuration: configuration({ updatedAt: new Date("2026-11-21T02:45:00.000Z") }),
        lastL4CleanupFailedAt: failedAt,
      }),
    );
    assert.equal(recovered.ok, true);
  });

  it("evaluates absolute maintenance windows", () => {
    assert.equal(insideMaintenanceWindow(maintenanceWindow, now), true);
    assert.equal(insideMaintenanceWindow(maintenanceWindow, new Date("2026-11-21T04:00:01.000Z")), false);
    assert.equal(insideMaintenanceWindow({ ...maintenanceWindow, start: "bad", end: "worse" }, now), false);
  });
});
