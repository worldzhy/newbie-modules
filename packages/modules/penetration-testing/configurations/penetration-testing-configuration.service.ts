import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { isIP } from "node:net";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";

import { PenetrationTestingTestObjectService } from "../assets/penetration-testing-test-object.service";
import { evaluatePenetrationTestingGate, parseClockMinutes } from "../gate/penetration-testing-gate";
import type { PenetrationTestingGateDecision } from "../gate/penetration-testing-gate";
import {
  findPlaybook,
  PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING,
  PENETRATION_TESTING_LEVELS,
  type PenetrationTestingLevel,
} from "../penetration-testing.constants";
import {
  PENETRATION_TESTING_RUNNER_CAPABILITY,
  type PenetrationTestingRunnerCapability,
} from "../ports/runner-capability.access";
import type {
  PenetrationTestingConfigurationSnapshot,
  PenetrationTestingFindingLocation,
  PenetrationTestingMaintenanceWindow,
  PenetrationTestingRequestTemplate,
  PenetrationTestingRunInputs,
} from "../ports/penetration-testing.contracts";

/** The saved execution scope of one target: CIDRs for every level plus the L4 window (ADR-082). */
export interface PenetrationTestingScope {
  id: string;
  subjectId: string;
  allowedCidrs: string[];
  maintenanceWindow?: PenetrationTestingMaintenanceWindow;
  updatedAt: Date;
}

export interface PenetrationTestingLevelReadiness {
  level: PenetrationTestingLevel;
  isReady: boolean;
  issue: string | null;
}

export interface PenetrationTestingConfigurationState {
  configuration: PenetrationTestingScope | null;
  levels: PenetrationTestingLevelReadiness[];
}

export interface SavePenetrationTestingScopeInput {
  allowedCidrs: string[];
  maintenanceWindow?: PenetrationTestingMaintenanceWindow;
}

export interface AdmittedPenetrationTestingRun {
  configurationId: string;
  snapshot: PenetrationTestingConfigurationSnapshot;
}

type ScopeRow = {
  id: string;
  subjectId: string;
  allowedCidrs: string[];
  maintenanceWindow: Prisma.JsonValue;
  updatedAt: Date;
};

/** The finding an L3 dispatch names, read for its origin and its frozen location (ADR-085). */
type FindingRow = {
  id: string;
  standardKey: string;
  criterionKey: string;
  metadata: Prisma.JsonValue;
};

/**
 * The target's execution scope and its per-level readiness projection
 * (ADR-082).
 *
 * Scope is written once per target and shared by every level. What is specific
 * to one dispatch — the L3 finding and attack class, the L4 playbook and test
 * object — is supplied by the caller and validated here, then frozen into the
 * run snapshot. Readiness answers "could this level dispatch right now"; it
 * never claims a level is ready because of a value the caller must still pick.
 *
 * Every gate here runs twice (ADR-090): at admission, so a dispatch is answered
 * with 400/409 on the request path, and again at execution, because admission is
 * not a precondition a run row carries — any caller of the skeleton can open one
 * for this subject kind, and the gates that read other rows (the cross-level
 * mutex, the L4 cleanup recovery) are exactly the ones a bypassed entry skips.
 */
@Injectable()
export class PenetrationTestingConfigurationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly testObjects: PenetrationTestingTestObjectService,
    @Optional()
    @Inject(PENETRATION_TESTING_RUNNER_CAPABILITY)
    private readonly runner?: PenetrationTestingRunnerCapability | null,
  ) {}

  async read(subjectId: string): Promise<PenetrationTestingConfigurationState> {
    const row = await this.prisma.penetrationTestingConfiguration.findUnique({ where: { subjectId } });
    const configuration = row ? toScope(row) : null;
    const scopeSnapshot: PenetrationTestingConfigurationSnapshot | null = configuration
      ? {
          allowedCidrs: configuration.allowedCidrs,
          ...(configuration.maintenanceWindow ? { maintenanceWindow: configuration.maintenanceWindow } : {}),
        }
      : null;
    const levels = await Promise.all(
      PENETRATION_TESTING_LEVELS.map(async (level) => {
        const decision = await this.evaluate(subjectId, level, configuration, scopeSnapshot, { scopeOnly: true });
        return { level, isReady: decision.ok, issue: decision.ok ? null : formatIssue(decision) };
      }),
    );
    return { configuration, levels };
  }

  async saveScope(
    subjectId: string,
    input: SavePenetrationTestingScopeInput,
  ): Promise<PenetrationTestingConfigurationState> {
    const scope = normalizeScopeInput(input);
    const target = await this.prisma.penetrationTestingTarget.findUnique({
      where: { subjectId },
      select: { id: true },
    });
    if (!target) throw new NotFoundException(`Penetration testing target ${subjectId} not found`);

    const data = {
      allowedCidrs: scope.allowedCidrs,
      maintenanceWindow: scope.maintenanceWindow
        ? (scope.maintenanceWindow as unknown as Prisma.InputJsonValue)
        : Prisma.DbNull,
    };
    await this.prisma.penetrationTestingConfiguration.upsert({
      where: { subjectId },
      create: { subjectId, ...data },
      update: data,
    });
    return this.read(subjectId);
  }

  /**
   * The single run admission point: read the scope, validate the caller's level
   * inputs against it, refuse a run that would collide with an active one, and
   * freeze both into the run's immutable snapshot.
   */
  async requireForRun(
    subjectId: string,
    level: PenetrationTestingLevel,
    inputs: PenetrationTestingRunInputs,
  ): Promise<AdmittedPenetrationTestingRun> {
    requireLevel(level);
    const row = await this.prisma.penetrationTestingConfiguration.findUnique({ where: { subjectId } });
    const scope = row ? toScope(row) : null;
    if (!scope) {
      throw new BadRequestException(
        `${level} cannot start a run: CONFIGURATION_MISSING (save the target's execution scope first).`,
      );
    }

    const finding = level === "L3" ? await this.findFinding(subjectId, inputs.findingId) : null;
    const snapshot = normalizeConfigurationSnapshot(level, {
      allowedCidrs: scope.allowedCidrs,
      ...(level === "L4" ? { maintenanceWindow: scope.maintenanceWindow } : {}),
      ...inputs,
      ...(level === "L3" ? { findingLocation: readVerificationTarget(finding) } : {}),
    });
    const decision = await this.evaluate(subjectId, level, scope, snapshot, { finding });
    if (!decision.ok) {
      throw new BadRequestException(`${level} cannot start a run: ${formatIssue(decision)}`);
    }
    await this.assertNoConflictingActiveRun(subjectId, level);
    return { configurationId: scope.id, snapshot };
  }

  /**
   * Revalidate a run's frozen inputs at execution time: the values stay the ones
   * admission froze (ADR-085 D5 — the finding row is not read again, so resolving
   * or deleting it cannot veto a run), while the gates that read other rows are
   * re-checked here (ADR-090): the cross-level mutex, with this run's own
   * `auditId` excluded, and the L4 cleanup recovery.
   *
   * The recovery gate compares against the scope's last save, so that one
   * timestamp is read here — a run admitted against another entry must not act on
   * unfinished state, and an operator who saved the scope after a failed cleanup
   * must still be able to dispatch.
   */
  async assertSnapshotForExecution(
    subjectId: string,
    level: PenetrationTestingLevel,
    configurationId: string,
    value: unknown,
    auditId: string,
  ): Promise<PenetrationTestingConfigurationSnapshot> {
    requireLevel(level);
    const snapshot = normalizeConfigurationSnapshot(level, value);
    await this.assertNoConflictingActiveRun(subjectId, level, auditId);

    const saved = await this.prisma.penetrationTestingConfiguration.findUnique({
      where: { id: configurationId },
      select: { subjectId: true, updatedAt: true },
    });
    if (!saved || saved.subjectId !== subjectId) {
      throw new BadRequestException(
        `Execution scope ${configurationId} no longer exists for target ${subjectId}; the run cannot proceed.`,
      );
    }

    const decision = await this.evaluate(
      subjectId,
      level,
      { id: configurationId, subjectId, allowedCidrs: snapshot.allowedCidrs, updatedAt: saved.updatedAt },
      snapshot,
      { finding: null, findingProvedAtAdmission: true },
    );
    if (!decision.ok) {
      throw new BadRequestException(`Run configuration is no longer executable: ${formatIssue(decision)}`);
    }
    return snapshot;
  }

  /**
   * The cross-level mutex: active testing is exclusive per target. L4 requires
   * every other run to be finished, and no lower level may start while L4 is
   * active — the one invariant the per-version index cannot express, since two
   * levels are two versions.
   *
   * `auditId` names the run asking, so the execution path can exclude the row it
   * is executing; admission passes nothing because its row does not exist yet.
   */
  private async assertNoConflictingActiveRun(
    subjectId: string,
    level: PenetrationTestingLevel,
    auditId?: string,
  ): Promise<void> {
    const standardKeys = await this.activeStandardKeys(subjectId, auditId);
    const conflict =
      level === "L4" ? standardKeys.length > 0 : standardKeys.includes(PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING);
    if (conflict) {
      throw new ConflictException(`Penetration-testing run refused: ACTIVE_RUN_CONFLICT (${standardKeys.join(", ")})`);
    }
  }

  /** The standardKeys of the subject's active runs, minus the one asking. */
  private async activeStandardKeys(subjectId: string, excludeAuditId?: string): Promise<string[]> {
    const active = await this.prisma.evaluationRun.findMany({
      where: { subjectId, status: { in: ["QUEUED", "RUNNING"] } },
      select: { ruleSetVersionId: true, judgmentConfig: true },
    });
    const others = excludeAuditId ? active.filter((run) => readAuditId(run.judgmentConfig) !== excludeAuditId) : active;
    if (others.length === 0) return [];
    const versions = await this.prisma.evaluationRuleSetVersion.findMany({
      where: { id: { in: others.map((run) => run.ruleSetVersionId) } },
      select: { standardKey: true },
    });
    return [...new Set(versions.map((version) => version.standardKey))];
  }

  private async evaluate(
    subjectId: string,
    level: PenetrationTestingLevel,
    scope: PenetrationTestingScope | null,
    snapshot: PenetrationTestingConfigurationSnapshot | null,
    options: {
      scopeOnly?: boolean;
      finding?: FindingRow | null;
      findingProvedAtAdmission?: boolean;
    } = {},
  ): Promise<PenetrationTestingGateDecision> {
    const [target, subject] = await Promise.all([
      this.prisma.penetrationTestingTarget.findUnique({
        where: { subjectId },
        select: {
          environment: true,
          verificationStatus: true,
          isActive: true,
          skipVerification: true,
          declaredPorts: true,
        },
      }),
      this.prisma.evaluationSubject.findUnique({
        where: { id: subjectId },
        select: { subjectKey: true },
      }),
    ]);
    if (!target) throw new NotFoundException(`Penetration testing target ${subjectId} not found`);
    if (!subject) throw new NotFoundException(`Evaluation subject ${subjectId} not found`);

    const finding =
      options.finding !== undefined ? options.finding : await this.findFinding(subjectId, snapshot?.findingId);
    const playbook = findPlaybook(snapshot?.playbookId);
    const testObject =
      level === "L4" && playbook && snapshot?.testObjectId
        ? await this.testObjects.findUsable(snapshot.testObjectId, subjectId, playbook.testObjectKind, new Date())
        : null;
    const l4RecoveryPendingAt = level === "L4" ? await this.l4RecoveryPendingAt(subjectId) : null;

    return evaluatePenetrationTestingGate({
      subjectId,
      level,
      target: {
        environment: target.environment,
        verificationStatus: target.verificationStatus,
        isActive: target.isActive,
        skipVerification: target.skipVerification,
        origin: subject.subjectKey,
        ports: target.declaredPorts,
      },
      configuration:
        scope && snapshot
          ? {
              configurationId: scope.id,
              subjectId,
              level,
              scopeUpdatedAt: scope.updatedAt,
              ...snapshot,
            }
          : null,
      runnerLevels: this.runner?.levels() ?? [],
      runnerAttackClasses: this.runner?.attackClasses() ?? [],
      finding: finding ? { standardKey: finding.standardKey, criterionKey: finding.criterionKey } : null,
      testObject,
      l4RecoveryPendingAt,
      now: new Date(),
      scopeOnly: options.scopeOnly,
      findingProvedAtAdmission: options.findingProvedAtAdmission,
    });
  }

  private findFinding(subjectId: string, findingId: string | undefined): Promise<FindingRow | null> {
    if (!findingId) return Promise.resolve(null);
    return this.prisma.evaluationFinding.findFirst({
      where: { id: findingId, subjectId },
      select: { id: true, standardKey: true, criterionKey: true, metadata: true },
    });
  }

  /**
   * When the last L4 execution that has no verified completion began or ended
   * (ADR-087). Two shapes count: a cleanup that failed, and a row that never
   * reached a terminal write because the process died mid-action. The mark is
   * the row's completion, falling back to its start, so saving the scope during
   * the run no longer hides either one; a later successful L4 no longer shadows
   * an earlier failure.
   */
  private async l4RecoveryPendingAt(subjectId: string): Promise<Date | null> {
    const latest = await this.prisma.penetrationTestingExecution.findFirst({
      where: { subjectId, level: "L4", OR: [{ outcome: "CLEANUP_FAILED" }, { finishedAt: null }] },
      orderBy: { startedAt: "desc" },
      select: { startedAt: true, finishedAt: true },
    });
    if (!latest) return null;
    return latest.finishedAt ?? latest.startedAt;
  }
}

function toScope(row: ScopeRow): PenetrationTestingScope {
  const maintenanceWindow = parseMaintenanceWindow(row.maintenanceWindow);
  return {
    id: row.id,
    subjectId: row.subjectId,
    allowedCidrs: row.allowedCidrs,
    ...(maintenanceWindow ? { maintenanceWindow } : {}),
    updatedAt: row.updatedAt,
  };
}

/** Syntax of the saved scope: CIDR list plus the optional daily L4 window. */
export function normalizeScopeInput(input: unknown): SavePenetrationTestingScopeInput {
  if (!isRecord(input)) throw new BadRequestException("Execution scope must be an object.");
  if (!Array.isArray(input.allowedCidrs) || input.allowedCidrs.some((entry) => typeof entry !== "string")) {
    throw new BadRequestException("allowedCidrs must be an array of strings.");
  }
  const maintenanceWindow = normalizeMaintenanceWindow(input.maintenanceWindow);
  return {
    allowedCidrs: normalizeCidrs(input.allowedCidrs),
    ...(maintenanceWindow ? { maintenanceWindow } : {}),
  };
}

/** Which level-specific inputs a dispatch may carry; anything else is refused. */
export function normalizeRunInputs(level: PenetrationTestingLevel, input: unknown): PenetrationTestingRunInputs {
  if (!isRecord(input)) throw new BadRequestException("Run inputs must be an object.");
  const findingId = optionalString(input.findingId, "findingId");
  const attackClass = optionalString(input.attackClass, "attackClass");
  const playbookId = optionalString(input.playbookId, "playbookId");
  const testObjectId = optionalString(input.testObjectId, "testObjectId");

  if (level !== "L3" && (findingId || attackClass)) {
    throw new BadRequestException("findingId and attackClass are only valid for L3.");
  }
  if (level !== "L4" && (playbookId || testObjectId)) {
    throw new BadRequestException("playbookId and testObjectId are only valid for L4.");
  }
  return {
    ...(findingId ? { findingId } : {}),
    ...(attackClass ? { attackClass } : {}),
    ...(playbookId ? { playbookId } : {}),
    ...(testObjectId ? { testObjectId } : {}),
  };
}

/** Snapshot shape of one run: the saved scope values this level uses plus its inputs. */
export function normalizeConfigurationSnapshot(
  level: PenetrationTestingLevel,
  value: unknown,
): PenetrationTestingConfigurationSnapshot {
  const scope = normalizeScopeInput(value);
  return { ...scope, ...normalizeRunInputs(level, value), ...normalizeSnapshotFindingLocation(level, value) };
}

/**
 * The frozen L3 location (ADR-085 D1). The module writes this field itself, so a
 * stored value that does not parse means the snapshot was tampered with.
 */
function normalizeSnapshotFindingLocation(
  level: PenetrationTestingLevel,
  value: unknown,
): { findingLocation?: PenetrationTestingFindingLocation } {
  const raw = isRecord(value) ? value.findingLocation : undefined;
  if (raw == null) return {};
  if (level !== "L3") throw new BadRequestException("findingLocation is only valid for L3.");
  const location = readFindingLocation(raw);
  if (!location) {
    throw new BadRequestException("findingLocation must be an http(s) url with optional method and parameter.");
  }
  return { findingLocation: location };
}

/**
 * The engine finding's own coordinate (ADR-085 D2). Absent or malformed means
 * the finding is not verifiable: the module never guesses a location.
 */
function readVerificationTarget(finding: FindingRow | null): PenetrationTestingFindingLocation | undefined {
  const metadata = finding?.metadata;
  if (!isRecord(metadata)) return undefined;
  return readFindingLocation(metadata.verificationTarget);
}

const FINDING_LOCATION_METHODS = new Set(["GET", "POST"]);
const REQUEST_TEMPLATE_CONTENT_TYPES = new Set(["application/x-www-form-urlencoded", "application/json"]);
const REQUEST_TEMPLATE_MAX_FIELDS = 16;
const REQUEST_TEMPLATE_MAX_VALUE_LENGTH = 256;

function readFindingLocation(value: unknown): PenetrationTestingFindingLocation | undefined {
  if (!isRecord(value)) return undefined;
  const url = typeof value.url === "string" ? value.url.trim() : "";
  if (!isAbsoluteHttpUrl(url)) return undefined;
  const method = typeof value.method === "string" ? value.method.trim().toUpperCase() : "";
  if (method && !FINDING_LOCATION_METHODS.has(method)) return undefined;
  const parameter = typeof value.parameter === "string" ? value.parameter.trim() : "";
  const request = readRequestTemplate(value.request);
  if (request === null) return undefined;
  // ADR-094: a request template belongs to POST only.
  if (request && method !== "POST") return undefined;
  return {
    url,
    ...(method ? { method: method as "GET" | "POST" } : {}),
    ...(parameter ? { parameter } : {}),
    ...(request ? { request } : {}),
  };
}

/**
 * Read the controlled POST body template (ADR-094). `undefined` means absent;
 * `null` means present but malformed, so the caller treats the location as invalid.
 */
function readRequestTemplate(value: unknown): PenetrationTestingRequestTemplate | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) return null;
  const contentType = typeof value.contentType === "string" ? value.contentType.trim() : "";
  if (!REQUEST_TEMPLATE_CONTENT_TYPES.has(contentType)) return null;
  if (!isRecord(value.fields)) return null;
  const entries = Object.entries(value.fields);
  if (entries.length > REQUEST_TEMPLATE_MAX_FIELDS) return null;
  const fields: Record<string, string> = {};
  for (const [key, entry] of entries) {
    if (typeof entry !== "string" || entry.length > REQUEST_TEMPLATE_MAX_VALUE_LENGTH) return null;
    fields[key] = entry;
  }
  return {
    contentType: contentType as PenetrationTestingRequestTemplate["contentType"],
    fields,
  };
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname !== "";
  } catch {
    return false;
  }
}

export function normalizeCidrs(input: string[]): string[] {
  const normalized: string[] = [];
  for (const entry of input) {
    const cidr = entry.trim();
    if (!cidr) throw new BadRequestException("allowedCidrs must not contain an empty entry.");
    const [base, prefixText] = cidr.split("/");
    const family = isIP(base);
    if (!family) throw new BadRequestException(`allowedCidrs entry '${cidr}' is not a valid IPv4 or IPv6 CIDR.`);
    if (prefixText !== undefined) {
      const max = family === 4 ? 32 : 128;
      const prefix = Number(prefixText);
      if (!/^\d+$/.test(prefixText) || !Number.isInteger(prefix) || prefix < 0 || prefix > max) {
        throw new BadRequestException(`allowedCidrs entry '${cidr}' must carry an IPv${family} prefix of 0-${max}.`);
      }
    }
    normalized.push(cidr);
  }
  return [...new Set(normalized)];
}

function normalizeMaintenanceWindow(value: unknown): PenetrationTestingMaintenanceWindow | undefined {
  if (value == null) return undefined;
  if (!isRecord(value)) throw new BadRequestException("maintenanceWindow must be an object.");
  const startTime = typeof value.startTime === "string" ? value.startTime.trim() : "";
  const endTime = typeof value.endTime === "string" ? value.endTime.trim() : "";
  const timezone = typeof value.timezone === "string" ? value.timezone.trim() : "";
  const start = parseClockMinutes(startTime);
  const end = parseClockMinutes(endTime);
  if (start === null || end === null) {
    throw new BadRequestException("maintenanceWindow.startTime and .endTime must be HH:mm wall-clock times.");
  }
  if (start === end) {
    throw new BadRequestException("maintenanceWindow.endTime must differ from startTime.");
  }
  if (!timezone) throw new BadRequestException("maintenanceWindow.timezone is required.");
  if (!isTimeZone(timezone)) {
    throw new BadRequestException(`maintenanceWindow.timezone '${timezone}' is not a known IANA time zone.`);
  }
  return { startTime, endTime, timezone };
}

function parseMaintenanceWindow(value: unknown): PenetrationTestingMaintenanceWindow | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.startTime !== "string" || typeof value.endTime !== "string" || typeof value.timezone !== "string") {
    return undefined;
  }
  return { startTime: value.startTime, endTime: value.endTime, timezone: value.timezone };
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== "string") throw new BadRequestException(`${field} must be a string.`);
  return value.trim() || undefined;
}

function requireLevel(value: string): void {
  if (!(PENETRATION_TESTING_LEVELS as readonly string[]).includes(value)) {
    throw new BadRequestException(
      `Level '${value}' is not supported; expected ${PENETRATION_TESTING_LEVELS.join(", ")}.`,
    );
  }
}

/**
 * The auditId a run row carries (ADR-087): the identity of one execution, so the
 * execution-time mutex can tell "another run" from "the run asking".
 */
function readAuditId(judgmentConfig: Prisma.JsonValue): string | null {
  if (!isRecord(judgmentConfig)) return null;
  const auditId = judgmentConfig.auditId;
  return typeof auditId === "string" ? auditId : null;
}

function formatIssue(decision: PenetrationTestingGateDecision): string {
  if (decision.ok) return "OK";
  return `${decision.reason}${decision.detail ? ` (${decision.detail})` : ""}`;
}
