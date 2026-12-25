import {
  findPlaybook,
  l3AttackClassesForCriterion,
  PENETRATION_TESTING_KEY_VULNERABILITY_SCAN,
  PENETRATION_TESTING_PLAYBOOKS,
  type PenetrationTestingLevel,
} from "../penetration-testing.constants";
import type { PenetrationTestingTestObjectRecord } from "../assets/penetration-testing-test-object.service";
import type {
  PenetrationTestingConfigurationSnapshot,
  PenetrationTestingMaintenanceWindow,
} from "../ports/penetration-testing.contracts";

/** The target's saved execution scope plus the level inputs of this dispatch (ADR-082). */
export interface PenetrationTestingRunGateRecord extends PenetrationTestingConfigurationSnapshot {
  configurationId: string;
  subjectId: string;
  level: PenetrationTestingLevel;
  /** Scope row last save; an L4 run is refused until it is newer than a failed cleanup. */
  scopeUpdatedAt: Date;
}

/** The target facts the gate reads; `origin` and `ports` bound the frozen L3 location (ADR-086). */
export interface PenetrationTestingGateTarget {
  environment: string;
  verificationStatus: string;
  isActive: boolean;
  skipVerification: boolean;
  /** Canonical origin (`scheme://host[:port]`) the target was registered with. */
  origin: string;
  /** Declared ports; empty means the scheme default. */
  ports: number[];
}

export type PenetrationTestingGateReason =
  | "TARGET_NOT_ACTIVE"
  | "TARGET_NOT_VERIFIED"
  | "TARGET_REVOKED"
  | "CONFIGURATION_MISSING"
  | "LEVEL_NOT_SUPPORTED"
  | "L3_FINDING_REQUIRED"
  | "L3_FINDING_NOT_FOUND"
  | "L3_FINDING_NOT_VERIFIABLE"
  | "L3_FINDING_OUTSIDE_TARGET"
  | "L3_ATTACK_CLASS_REQUIRED"
  | "L3_ATTACK_CLASS_UNKNOWN"
  | "L3_ATTACK_CLASS_NOT_SUPPORTED"
  | "L3_ATTACK_CLASS_MISMATCH"
  | "L4_ENVIRONMENT_NOT_ALLOWED"
  | "L4_MAINTENANCE_WINDOW_MISSING"
  | "L4_OUTSIDE_MAINTENANCE_WINDOW"
  | "L4_CLEANUP_PENDING_RECOVERY"
  | "PLAYBOOK_UNKNOWN"
  | "TEST_OBJECT_MISSING";

export interface PenetrationTestingGateInput {
  subjectId: string;
  level: PenetrationTestingLevel;
  target: PenetrationTestingGateTarget;
  /** Null when the target has no saved execution scope. */
  configuration: PenetrationTestingRunGateRecord | null;
  /** Levels the deployment's runner can execute; an empty list blocks every level. */
  runnerLevels: readonly PenetrationTestingLevel[];
  /** L3 attack classes the deployment's runner can verify; empty makes L3 unusable. */
  runnerAttackClasses: readonly string[];
  /** The referenced L3 finding's origin (ADR-085 D3); null when it does not exist on this subject. */
  finding: { standardKey: string; criterionKey: string } | null;
  /**
   * When the last L4 execution that has no verified completion started or
   * ended: a failed cleanup, or a row that never finished because the process
   * died (ADR-087). Null when every L4 execution is accounted for.
   */
  l4RecoveryPendingAt: Date | null;
  testObject: PenetrationTestingTestObjectRecord | null;
  now: Date;
  /**
   * Readiness projection: checks that depend on the dispatch's own inputs (the
   * L3 finding and attack class, the L4 playbook and test object) are skipped,
   * because they are chosen per dispatch and not part of the saved scope.
   */
  scopeOnly?: boolean;
  /**
   * Execution revalidation: admission already proved the finding's origin and
   * class match, and the frozen snapshot is what runs (ADR-085 D5). The finding
   * row is not read again, so resolving or deleting it cannot veto a run.
   */
  findingProvedAtAdmission?: boolean;
}

export type PenetrationTestingGateDecision =
  | {
      ok: true;
      configuration: PenetrationTestingRunGateRecord;
      testObject: PenetrationTestingTestObjectRecord | null;
      playbookId: string | null;
    }
  | { ok: false; reason: PenetrationTestingGateReason; detail?: string };

/**
 * Pure fail-closed validation shared by settings readiness, run admission and
 * execution revalidation. Every call answers "could this level dispatch right
 * now", so readiness and admission can never disagree.
 */
export function evaluatePenetrationTestingGate(input: PenetrationTestingGateInput): PenetrationTestingGateDecision {
  if (!input.target.isActive) return { ok: false, reason: "TARGET_NOT_ACTIVE" };
  if (input.target.verificationStatus === "REVOKED") {
    return { ok: false, reason: "TARGET_REVOKED" };
  }
  if (!input.target.skipVerification && input.target.verificationStatus !== "VERIFIED") {
    return { ok: false, reason: "TARGET_NOT_VERIFIED", detail: input.target.verificationStatus };
  }

  const configuration = input.configuration;
  if (!configuration) return { ok: false, reason: "CONFIGURATION_MISSING" };
  if (!input.runnerLevels.includes(input.level)) {
    return { ok: false, reason: "LEVEL_NOT_SUPPORTED", detail: input.level };
  }

  if (input.level === "L3") {
    if (input.scopeOnly) {
      // A level whose declaration carries no attack class cannot be dispatched
      // at all, so readiness must say so instead of offering a doomed run.
      if (input.runnerAttackClasses.length === 0) {
        return { ok: false, reason: "L3_ATTACK_CLASS_NOT_SUPPORTED", detail: "no executable attack class" };
      }
    } else {
      if (!configuration.findingId) return { ok: false, reason: "L3_FINDING_REQUIRED" };
      if (!configuration.attackClass) return { ok: false, reason: "L3_ATTACK_CLASS_REQUIRED" };
      if (!PENETRATION_TESTING_PLAYBOOKS.some((playbook) => playbook.attackClass === configuration.attackClass)) {
        return { ok: false, reason: "L3_ATTACK_CLASS_UNKNOWN", detail: configuration.attackClass };
      }
      // The module may ask for a class its own catalogue knows, but this
      // deployment's runner has to implement one (ADR-086).
      if (!input.runnerAttackClasses.includes(configuration.attackClass)) {
        return { ok: false, reason: "L3_ATTACK_CLASS_NOT_SUPPORTED", detail: configuration.attackClass };
      }
      if (!input.findingProvedAtAdmission) {
        if (!input.finding) return { ok: false, reason: "L3_FINDING_NOT_FOUND" };
        // Only a scan finding can be verified, and only as the classes its
        // criterion maps to (ADR-085 D3): an L1 finding has no verifiable class.
        const verifiableAs =
          input.finding.standardKey === PENETRATION_TESTING_KEY_VULNERABILITY_SCAN
            ? l3AttackClassesForCriterion(input.finding.criterionKey)
            : [];
        if (!verifiableAs.includes(configuration.attackClass)) {
          return {
            ok: false,
            reason: "L3_ATTACK_CLASS_MISMATCH",
            detail: `${input.finding.criterionKey}/${configuration.attackClass}`,
          };
        }
      }
      // The location is frozen from the finding's own metadata; no coordinate
      // means the module refuses instead of guessing one (ADR-085 D2). It also
      // has to sit on the target the run was admitted for (ADR-086).
      if (!configuration.findingLocation) {
        return { ok: false, reason: "L3_FINDING_NOT_VERIFIABLE", detail: input.finding?.criterionKey ?? "snapshot" };
      }
      // ADR-094: a POST coordinate is only verifiable with its frozen request
      // template, and the named injection point has to be one of its fields.
      const location = configuration.findingLocation;
      if (location.method === "POST") {
        if (!location.request) {
          return { ok: false, reason: "L3_FINDING_NOT_VERIFIABLE", detail: "request-template-missing" };
        }
        if (location.parameter && !(location.parameter in location.request.fields)) {
          return {
            ok: false,
            reason: "L3_FINDING_NOT_VERIFIABLE",
            detail: `parameter-missing:${location.parameter}`,
          };
        }
      }
      if (!locationInsideTarget(location.url, input.target)) {
        return {
          ok: false,
          reason: "L3_FINDING_OUTSIDE_TARGET",
          detail: location.url,
        };
      }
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
  if (!insideMaintenanceWindow(window, input.now)) {
    return { ok: false, reason: "L4_OUTSIDE_MAINTENANCE_WINDOW" };
  }
  if (input.l4RecoveryPendingAt && input.l4RecoveryPendingAt.getTime() >= configuration.scopeUpdatedAt.getTime()) {
    return {
      ok: false,
      reason: "L4_CLEANUP_PENDING_RECOVERY",
      detail: input.l4RecoveryPendingAt.toISOString(),
    };
  }

  if (input.scopeOnly) {
    return { ok: true, configuration, testObject: null, playbookId: null };
  }

  const playbook = findPlaybook(configuration.playbookId);
  if (!playbook) return { ok: false, reason: "PLAYBOOK_UNKNOWN", detail: configuration.playbookId };
  if (!configuration.testObjectId || !input.testObject) return { ok: false, reason: "TEST_OBJECT_MISSING" };

  return { ok: true, configuration, testObject: input.testObject, playbookId: playbook.id };
}

/**
 * Whether a frozen L3 coordinate sits on the target the run was admitted for
 * (ADR-086). Only the URL's own host and port are compared — the module performs
 * no DNS — so the hostname must equal the registered origin's and the port must
 * be declared (or the scheme default when none are declared).
 */
export function locationInsideTarget(
  url: string,
  target: Pick<PenetrationTestingGateTarget, "origin" | "ports">,
): boolean {
  let location: URL;
  let origin: URL;
  try {
    location = new URL(url);
    origin = new URL(target.origin);
  } catch {
    return false;
  }
  if (location.hostname !== origin.hostname) return false;
  const defaultPort = (candidate: URL) => Number(candidate.port || (candidate.protocol === "https:" ? 443 : 80));
  const declared = target.ports.length > 0 ? target.ports : [defaultPort(origin)];
  return declared.includes(defaultPort(location));
}

/** `HH:mm` window start and `HH:mm` window end, exclusive of the end instant. */
export function insideMaintenanceWindow(window: PenetrationTestingMaintenanceWindow, now: Date): boolean {
  const start = parseClockMinutes(window.startTime);
  const end = parseClockMinutes(window.endTime);
  if (start === null || end === null || start === end) return false;
  const current = minutesInTimeZone(now, window.timezone);
  if (current === null) return false;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

/** Minutes since midnight for `HH:mm`, or null when the value is not a wall-clock time. */
export function parseClockMinutes(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Wall-clock minutes of `instant` inside `timeZone`, or null for an unknown zone. */
export function minutesInTimeZone(instant: Date, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(instant);
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
    return hour * 60 + minute;
  } catch {
    return null;
  }
}
