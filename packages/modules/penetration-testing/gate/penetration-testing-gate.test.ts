import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  evaluatePenetrationTestingGate,
  insideMaintenanceWindow,
  parseClockMinutes,
  type PenetrationTestingGateInput,
  type PenetrationTestingRunGateRecord,
} from "./penetration-testing-gate";
import type { PenetrationTestingTestObjectRecord } from "../assets/penetration-testing-test-object.service";
import { PENETRATION_TESTING_L3_ATTACK_CLASSES, PENETRATION_TESTING_PLAYBOOKS } from "../penetration-testing.constants";

const now = new Date("2026-11-21T10:00:00.000Z"); // 18:00 in Asia/Shanghai
const target = {
  environment: "NON_PRODUCTION",
  verificationStatus: "VERIFIED",
  isActive: true,
  skipVerification: false,
  origin: "https://example.com",
  ports: [],
};
const maintenanceWindow = { startTime: "17:00", endTime: "19:00", timezone: "Asia/Shanghai" };
const allLevels = ["L1", "L2", "L3", "L4"] as const;
const allAttackClasses = ["sql-injection", "stored-xss", "command-injection", "unrestricted-file-upload"] as const;

function configuration(overrides: Partial<PenetrationTestingRunGateRecord> = {}): PenetrationTestingRunGateRecord {
  return {
    configurationId: "configuration-1",
    subjectId: "subject-1",
    level: "L4",
    scopeUpdatedAt: now,
    allowedCidrs: ["93.184.216.0/24"],
    maintenanceWindow,
    playbookId: "sqli-write-proof",
    testObjectId: "object-1",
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
    runnerLevels: allLevels,
    runnerAttackClasses: allAttackClasses,
    finding: null,
    testObject: testObject(),
    l4RecoveryPendingAt: null,
    now,
    ...overrides,
  };
}

describe("penetration-testing gate", () => {
  it("maps every verifiable attack class to a playbook", () => {
    for (const [criterionKey, classes] of Object.entries(PENETRATION_TESTING_L3_ATTACK_CLASSES)) {
      assert.ok(classes.length > 0, `${criterionKey} must map to at least one class`);
      for (const attackClass of classes) {
        assert.ok(
          PENETRATION_TESTING_PLAYBOOKS.some((playbook) => playbook.attackClass === attackClass),
          `${attackClass} has no playbook`,
        );
      }
    }
  });
  it("fails closed for inactive, unverified, revoked or missing target scope", () => {
    for (const [candidate, reason] of [
      [input({ target: { ...target, isActive: false } }), "TARGET_NOT_ACTIVE"],
      [input({ target: { ...target, verificationStatus: "PENDING" } }), "TARGET_NOT_VERIFIED"],
      [input({ target: { ...target, verificationStatus: "REVOKED" } }), "TARGET_REVOKED"],
      [input({ configuration: null }), "CONFIGURATION_MISSING"],
    ] as const) {
      const decision = evaluatePenetrationTestingGate(candidate);
      assert.equal(decision.ok, false);
      if (!decision.ok) assert.equal(decision.reason, reason);
    }
  });

  it("bypasses the VERIFIED requirement when skipVerification is set, but never revokes or reactivates", () => {
    const l1Config = { level: "L1" as const };
    for (const status of ["PENDING", "FAILED"] as const) {
      const bypassed = evaluatePenetrationTestingGate(
        input({
          target: { ...target, verificationStatus: status, skipVerification: true },
          level: "L1",
          configuration: configuration(l1Config),
          runnerLevels: ["L1"],
        }),
      );
      assert.equal(bypassed.ok, true);
    }

    const revokedStillBlocked = evaluatePenetrationTestingGate(
      input({ target: { ...target, verificationStatus: "REVOKED", skipVerification: true } }),
    );
    assert.equal(revokedStillBlocked.ok, false);
    if (!revokedStillBlocked.ok) assert.equal(revokedStillBlocked.reason, "TARGET_REVOKED");

    const inactiveStillBlocked = evaluatePenetrationTestingGate(
      input({ target: { ...target, isActive: false, skipVerification: true } }),
    );
    assert.equal(inactiveStillBlocked.ok, false);
    if (!inactiveStillBlocked.ok) assert.equal(inactiveStillBlocked.reason, "TARGET_NOT_ACTIVE");
  });

  it("refuses a level the deployment's runner cannot execute", () => {
    const l1 = input({ level: "L1", configuration: configuration({ level: "L1" }), runnerLevels: ["L1"] });
    assert.equal(evaluatePenetrationTestingGate(l1).ok, true);

    const l3 = input({ level: "L3", configuration: configuration({ level: "L3" }), runnerLevels: ["L1", "L4"] });
    const decision = evaluatePenetrationTestingGate(l3);
    assert.equal(decision.ok, false);
    if (!decision.ok) {
      assert.equal(decision.reason, "LEVEL_NOT_SUPPORTED");
      assert.equal(decision.detail, "L3");
    }

    const unbound = evaluatePenetrationTestingGate(input({ level: "L1", runnerLevels: [] }));
    assert.equal(unbound.ok, false);
    if (!unbound.ok) assert.equal(unbound.reason, "LEVEL_NOT_SUPPORTED");
  });

  it("requires an L3 finding on the subject and a known attack class", () => {
    const l3 = configuration({
      level: "L3",
      findingId: "finding-1",
      attackClass: "sql-injection",
      findingLocation: {
        url: "https://example.com/login",
        method: "POST",
        parameter: "q",
        request: { contentType: "application/x-www-form-urlencoded", fields: { q: "1" } },
      },
    });
    const scanFinding = { standardKey: "vulnerability-scan", criterionKey: "injection" };
    const missingFinding = evaluatePenetrationTestingGate(
      input({ level: "L3", configuration: l3, testObject: null, finding: null }),
    );
    assert.equal(missingFinding.ok, false);
    if (!missingFinding.ok) assert.equal(missingFinding.reason, "L3_FINDING_NOT_FOUND");

    const unknownClass = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({ ...l3, attackClass: "unknown" }),
        testObject: null,
        finding: scanFinding,
      }),
    );
    assert.equal(unknownClass.ok, false);
    if (!unknownClass.ok) assert.equal(unknownClass.reason, "L3_ATTACK_CLASS_UNKNOWN");

    const valid = evaluatePenetrationTestingGate(
      input({ level: "L3", configuration: l3, testObject: null, finding: scanFinding }),
    );
    assert.equal(valid.ok, true);
  });

  it("refuses an L3 finding that is not a scan finding or not mapped to the chosen class", () => {
    const l3 = configuration({
      level: "L3",
      findingId: "finding-1",
      attackClass: "sql-injection",
      findingLocation: { url: "https://example.com/login" },
    });

    const l1Finding = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: l3,
        testObject: null,
        finding: { standardKey: "attack-surface", criterionKey: "technology-disclosure" },
      }),
    );
    assert.equal(l1Finding.ok, false);
    if (!l1Finding.ok) {
      assert.equal(l1Finding.reason, "L3_ATTACK_CLASS_MISMATCH");
      assert.equal(l1Finding.detail, "technology-disclosure/sql-injection");
    }

    const unmappedClass = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({ ...l3, attackClass: "unrestricted-file-upload" }),
        testObject: null,
        finding: { standardKey: "vulnerability-scan", criterionKey: "injection" },
      }),
    );
    assert.equal(unmappedClass.ok, false);
    if (!unmappedClass.ok) assert.equal(unmappedClass.reason, "L3_ATTACK_CLASS_MISMATCH");

    const uploadFinding = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({
          ...l3,
          attackClass: "unrestricted-file-upload",
          findingLocation: {
            url: "https://example.com/upload",
            method: "POST",
            parameter: "file",
            request: { contentType: "application/x-www-form-urlencoded", fields: { file: "" } },
          },
        }),
        testObject: null,
        finding: { standardKey: "vulnerability-scan", criterionKey: "unrestricted-upload" },
      }),
    );
    assert.equal(uploadFinding.ok, true);
  });

  it("refuses an L3 finding without a frozen location", () => {
    const decision = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({ level: "L3", findingId: "finding-1", attackClass: "sql-injection" }),
        testObject: null,
        finding: { standardKey: "vulnerability-scan", criterionKey: "injection" },
      }),
    );
    assert.equal(decision.ok, false);
    if (!decision.ok) {
      assert.equal(decision.reason, "L3_FINDING_NOT_VERIFIABLE");
      assert.equal(decision.detail, "injection");
    }
  });

  it("refuses a POST location without its request template or with the parameter outside the fields", () => {
    const finding = { standardKey: "vulnerability-scan", criterionKey: "injection" };
    const missingTemplate = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({
          level: "L3",
          findingId: "finding-1",
          attackClass: "sql-injection",
          findingLocation: { url: "https://example.com/login", method: "POST", parameter: "q" },
        }),
        testObject: null,
        finding,
      }),
    );
    assert.equal(missingTemplate.ok, false);
    if (!missingTemplate.ok) {
      assert.equal(missingTemplate.reason, "L3_FINDING_NOT_VERIFIABLE");
      assert.equal(missingTemplate.detail, "request-template-missing");
    }

    const parameterOutsideFields = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({
          level: "L3",
          findingId: "finding-1",
          attackClass: "sql-injection",
          findingLocation: {
            url: "https://example.com/login",
            method: "POST",
            parameter: "q",
            request: { contentType: "application/x-www-form-urlencoded", fields: { other: "1" } },
          },
        }),
        testObject: null,
        finding,
      }),
    );
    assert.equal(parameterOutsideFields.ok, false);
    if (!parameterOutsideFields.ok) {
      assert.equal(parameterOutsideFields.reason, "L3_FINDING_NOT_VERIFIABLE");
      assert.equal(parameterOutsideFields.detail, "parameter-missing:q");
    }
  });

  it("skips dispatch inputs in the readiness projection", () => {
    const l3 = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({ level: "L3" }),
        testObject: null,
        scopeOnly: true,
      }),
    );
    assert.equal(l3.ok, true);

    const l4WithoutObject = evaluatePenetrationTestingGate(
      input({
        level: "L4",
        configuration: configuration({ playbookId: undefined }),
        testObject: null,
        scopeOnly: true,
      }),
    );
    assert.equal(l4WithoutObject.ok, true);

    const l4OutsideWindow = evaluatePenetrationTestingGate(
      input({
        level: "L4",
        configuration: configuration({
          maintenanceWindow: { ...maintenanceWindow, startTime: "01:00", endTime: "02:00" },
        }),
        testObject: null,
        scopeOnly: true,
      }),
    );
    assert.equal(l4OutsideWindow.ok, false);
    if (!l4OutsideWindow.ok) assert.equal(l4OutsideWindow.reason, "L4_OUTSIDE_MAINTENANCE_WINDOW");
  });

  it("refuses L4 outside a non-production target", () => {
    const decision = evaluatePenetrationTestingGate(input({ target: { ...target, environment: "PRODUCTION" } }));
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.reason, "L4_ENVIRONMENT_NOT_ALLOWED");
  });

  it("requires a saved window, a registered playbook and a usable test object", () => {
    const missingWindow = evaluatePenetrationTestingGate(
      input({ configuration: configuration({ maintenanceWindow: undefined }) }),
    );
    assert.equal(missingWindow.ok, false);
    if (!missingWindow.ok) assert.equal(missingWindow.reason, "L4_MAINTENANCE_WINDOW_MISSING");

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

  it("keeps L4 paused after failed cleanup until the scope is saved again", () => {
    const pendingSince = new Date("2026-11-21T09:30:00.000Z");
    const paused = evaluatePenetrationTestingGate(
      input({
        configuration: configuration({ scopeUpdatedAt: new Date("2026-11-21T09:00:00.000Z") }),
        l4RecoveryPendingAt: pendingSince,
      }),
    );
    assert.equal(paused.ok, false);
    if (!paused.ok) assert.equal(paused.reason, "L4_CLEANUP_PENDING_RECOVERY");

    const recovered = evaluatePenetrationTestingGate(
      input({
        configuration: configuration({ scopeUpdatedAt: new Date("2026-11-21T09:45:00.000Z") }),
        l4RecoveryPendingAt: pendingSince,
      }),
    );
    assert.equal(recovered.ok, true);
  });

  it("keeps L4 paused when the scope was saved while the L4 run was still in flight", () => {
    // The cleanup failure is marked by its completion, so a scope save that
    // happened after the run started no longer counts as a recovery (ADR-087).
    const decision = evaluatePenetrationTestingGate(
      input({
        configuration: configuration({ scopeUpdatedAt: new Date("2026-11-21T09:40:00.000Z") }),
        l4RecoveryPendingAt: new Date("2026-11-21T09:45:00.000Z"),
      }),
    );
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.reason, "L4_CLEANUP_PENDING_RECOVERY");
  });

  it("refuses an L3 attack class this deployment's runner does not implement", () => {
    const configurationWithFinding = configuration({
      level: "L3",
      findingId: "finding-1",
      attackClass: "stored-xss",
      findingLocation: { url: "https://example.com/login" },
    });
    const decision = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configurationWithFinding,
        testObject: null,
        runnerAttackClasses: ["sql-injection"],
        finding: { standardKey: "vulnerability-scan", criterionKey: "injection" },
      }),
    );
    assert.equal(decision.ok, false);
    if (!decision.ok) {
      assert.equal(decision.reason, "L3_ATTACK_CLASS_NOT_SUPPORTED");
      assert.equal(decision.detail, "stored-xss");
    }
  });

  it("reports L3 unready when the deployment declares no attack class at all", () => {
    const decision = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({ level: "L3" }),
        testObject: null,
        runnerAttackClasses: [],
        scopeOnly: true,
      }),
    );
    assert.equal(decision.ok, false);
    if (!decision.ok) {
      assert.equal(decision.reason, "L3_ATTACK_CLASS_NOT_SUPPORTED");
      assert.equal(decision.detail, "no executable attack class");
    }
  });

  it("refuses an L3 location that does not sit on the target (ADR-086)", () => {
    const configurationWithFinding = configuration({
      level: "L3",
      findingId: "finding-1",
      attackClass: "sql-injection",
      findingLocation: { url: "https://elsewhere.example.net/login" },
    });
    const decision = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configurationWithFinding,
        testObject: null,
        finding: { standardKey: "vulnerability-scan", criterionKey: "injection" },
      }),
    );
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.reason, "L3_FINDING_OUTSIDE_TARGET");

    const undeclaredPort = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({
          ...configurationWithFinding,
          findingLocation: { url: "https://example.com:8443/login" },
        }),
        testObject: null,
        finding: { standardKey: "vulnerability-scan", criterionKey: "injection" },
      }),
    );
    assert.equal(undeclaredPort.ok, false);
    if (!undeclaredPort.ok) assert.equal(undeclaredPort.reason, "L3_FINDING_OUTSIDE_TARGET");
  });

  it("revalidates an admitted L3 snapshot without reading the finding row (ADR-085 D5)", () => {
    const decision = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({
          level: "L3",
          findingId: "finding-1",
          attackClass: "sql-injection",
          findingLocation: { url: "https://example.com/login" },
        }),
        testObject: null,
        finding: null,
        findingProvedAtAdmission: true,
      }),
    );
    assert.equal(decision.ok, true);

    const withoutLocation = evaluatePenetrationTestingGate(
      input({
        level: "L3",
        configuration: configuration({ level: "L3", findingId: "finding-1", attackClass: "sql-injection" }),
        testObject: null,
        finding: null,
        findingProvedAtAdmission: true,
      }),
    );
    assert.equal(withoutLocation.ok, false);
    if (!withoutLocation.ok) {
      assert.equal(withoutLocation.reason, "L3_FINDING_NOT_VERIFIABLE");
      assert.equal(withoutLocation.detail, "snapshot");
    }
  });

  it("evaluates daily windows in their own time zone, including windows crossing midnight", () => {
    assert.equal(insideMaintenanceWindow(maintenanceWindow, now), true);
    assert.equal(insideMaintenanceWindow(maintenanceWindow, new Date("2026-11-21T11:00:00.000Z")), false);

    const overnight = { startTime: "22:00", endTime: "02:00", timezone: "Asia/Shanghai" };
    assert.equal(insideMaintenanceWindow(overnight, new Date("2026-11-21T15:00:00.000Z")), true); // 23:00 local
    assert.equal(insideMaintenanceWindow(overnight, new Date("2026-11-21T17:00:00.000Z")), true); // 01:00 local
    assert.equal(insideMaintenanceWindow(overnight, new Date("2026-11-21T10:00:00.000Z")), false); // 18:00 local

    assert.equal(insideMaintenanceWindow({ ...maintenanceWindow, startTime: "bad" }, now), false);
    assert.equal(insideMaintenanceWindow({ ...maintenanceWindow, timezone: "Not/AZone" }, now), false);
    assert.equal(insideMaintenanceWindow({ startTime: "02:00", endTime: "02:00", timezone: "UTC" }, now), false);
  });

  it("parses only wall-clock times", () => {
    assert.equal(parseClockMinutes("02:30"), 150);
    assert.equal(parseClockMinutes("24:00"), null);
    assert.equal(parseClockMinutes("2:30"), null);
    assert.equal(parseClockMinutes(150), null);
  });
});
