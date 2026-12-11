import {
  findPlaybook,
  PENETRATION_TESTING_PLAYBOOKS,
  type PenetrationTestingLevel,
} from "../penetration-testing.constants";
import type { PenetrationTestingTestObjectRecord } from "../assets/penetration-testing-test-object.service";
import type {
  PenetrationTestingConfigurationSnapshot,
  PenetrationTestingMaintenanceWindow,
} from "../ports/penetration-testing.contracts";

export interface PenetrationTestingConfigurationGateRecord extends PenetrationTestingConfigurationSnapshot {
  id: string;
  subjectId: string;
  level: PenetrationTestingLevel;
  updatedAt: Date;
}

export type PenetrationTestingGateReason =
  | "TARGET_NOT_ACTIVE"
  | "TARGET_NOT_VERIFIED"
  | "CONFIGURATION_MISSING"
  | "CONFIGURATION_SUBJECT_MISMATCH"
  | "CONFIGURATION_LEVEL_MISMATCH"
  | "L3_FINDING_REQUIRED"
  | "L3_FINDING_NOT_FOUND"
  | "L3_ATTACK_CLASS_REQUIRED"
  | "L3_ATTACK_CLASS_UNKNOWN"
  | "L4_ENVIRONMENT_NOT_ALLOWED"
  | "L4_MAINTENANCE_WINDOW_MISSING"
  | "L4_OUTSIDE_MAINTENANCE_WINDOW"
  | "L4_CLEANUP_PENDING_RECOVERY"
  | "PLAYBOOK_UNKNOWN"
  | "TEST_OBJECT_MISSING";

export interface PenetrationTestingGateInput {
  subjectId: string;
  level: PenetrationTestingLevel;
  target: { environment: string; verificationStatus: string; isActive: boolean };
  configuration: PenetrationTestingConfigurationGateRecord | null;
  findingExists: boolean;
  testObject: PenetrationTestingTestObjectRecord | null;
  lastL4CleanupFailedAt: Date | null;
  now: Date;
  /** Settings may store a future window; dispatch and execution require the window to contain now. */
  forRun: boolean;
}

export type PenetrationTestingGateDecision =
  | {
      ok: true;
      configuration: PenetrationTestingConfigurationGateRecord;
      testObject: PenetrationTestingTestObjectRecord | null;
      playbookId: string | null;
    }
  | { ok: false; reason: PenetrationTestingGateReason; detail?: string };

/** Pure fail-closed validation shared by settings, run admission and execution. */
export function evaluatePenetrationTestingGate(input: PenetrationTestingGateInput): PenetrationTestingGateDecision {
  if (!input.target.isActive) return { ok: false, reason: "TARGET_NOT_ACTIVE" };
  if (input.target.verificationStatus !== "VERIFIED") {
    return { ok: false, reason: "TARGET_NOT_VERIFIED", detail: input.target.verificationStatus };
  }

  const configuration = input.configuration;
  if (!configuration) return { ok: false, reason: "CONFIGURATION_MISSING" };
  if (configuration.subjectId !== input.subjectId) {
    return { ok: false, reason: "CONFIGURATION_SUBJECT_MISMATCH" };
  }
  if (configuration.level !== input.level) {
    return {
      ok: false,
      reason: "CONFIGURATION_LEVEL_MISMATCH",
      detail: `configuration is ${configuration.level}, run is ${input.level}`,
    };
  }

  if (input.level === "L3") {
    if (!configuration.findingId) return { ok: false, reason: "L3_FINDING_REQUIRED" };
    if (!input.findingExists) return { ok: false, reason: "L3_FINDING_NOT_FOUND" };
    if (!configuration.attackClass) return { ok: false, reason: "L3_ATTACK_CLASS_REQUIRED" };
    if (!PENETRATION_TESTING_PLAYBOOKS.some((playbook) => playbook.attackClass === configuration.attackClass)) {
      return { ok: false, reason: "L3_ATTACK_CLASS_UNKNOWN", detail: configuration.attackClass };
    }
  }

  if (input.level !== "L4") {
    return { ok: true, configuration, testObject: null, playbookId: null };
  }

  if (input.target.environment !== "NON_PRODUCTION") {
    return { ok: false, reason: "L4_ENVIRONMENT_NOT_ALLOWED", detail: input.target.environment };
  }
  const window = configuration.maintenanceWindow;
  if (!window) return { ok: false, reason: "L4_MAINTENANCE_WINDOW_MISSING" };
  if (input.forRun && !insideMaintenanceWindow(window, input.now)) {
    return { ok: false, reason: "L4_OUTSIDE_MAINTENANCE_WINDOW" };
  }
  if (
    input.forRun &&
    input.lastL4CleanupFailedAt &&
    input.lastL4CleanupFailedAt.getTime() >= configuration.updatedAt.getTime()
  ) {
    return {
      ok: false,
      reason: "L4_CLEANUP_PENDING_RECOVERY",
      detail: input.lastL4CleanupFailedAt.toISOString(),
    };
  }

  const playbook = findPlaybook(configuration.playbookId);
  if (!playbook) return { ok: false, reason: "PLAYBOOK_UNKNOWN", detail: configuration.playbookId };
  if (!configuration.testObjectId || !input.testObject) return { ok: false, reason: "TEST_OBJECT_MISSING" };

  return { ok: true, configuration, testObject: input.testObject, playbookId: playbook.id };
}

/** Absolute ISO-8601 instants define a concrete, non-recurring action window. */
export function insideMaintenanceWindow(window: PenetrationTestingMaintenanceWindow, now: Date): boolean {
  const start = Date.parse(window.start);
  const end = Date.parse(window.end);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return false;
  const at = now.getTime();
  return at >= start && at <= end;
}
