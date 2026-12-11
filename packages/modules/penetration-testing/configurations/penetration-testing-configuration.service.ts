import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { isIP } from "node:net";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";

import { PenetrationTestingTestObjectService } from "../assets/penetration-testing-test-object.service";
import {
  evaluatePenetrationTestingGate,
  type PenetrationTestingConfigurationGateRecord,
} from "../gate/penetration-testing-gate";
import {
  findPlaybook,
  PENETRATION_TESTING_LEVELS,
  type PenetrationTestingLevel,
} from "../penetration-testing.constants";
import type {
  PenetrationTestingConfigurationSnapshot,
  PenetrationTestingMaintenanceWindow,
} from "../ports/penetration-testing.contracts";

export type SavePenetrationTestingConfigurationInput = PenetrationTestingConfigurationSnapshot;

export type PenetrationTestingConfigurationRecord = PenetrationTestingConfigurationGateRecord;

export interface PenetrationTestingConfigurationState extends Omit<
  PenetrationTestingConfigurationRecord,
  "id" | "updatedAt"
> {
  id: string | null;
  updatedAt: Date | null;
  isReady: boolean;
  issue: string | null;
}

type ConfigurationRow = {
  id: string;
  subjectId: string;
  level: string;
  allowedCidrs: string[];
  findingId: string | null;
  attackClass: string | null;
  maintenanceWindow: Prisma.JsonValue;
  playbookId: string | null;
  testObjectId: string | null;
  updatedAt: Date;
};

/** Current per-level settings and their run-readiness projection (ADR-078). */
@Injectable()
export class PenetrationTestingConfigurationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly testObjects: PenetrationTestingTestObjectService,
  ) {}

  async list(subjectId: string): Promise<PenetrationTestingConfigurationState[]> {
    const rows = await this.prisma.penetrationTestingConfiguration.findMany({
      where: { subjectId },
      orderBy: { level: "asc" },
    });
    const byLevel = new Map(rows.map((row) => [row.level, row]));
    return Promise.all(
      PENETRATION_TESTING_LEVELS.map(async (level) => {
        const row = byLevel.get(level);
        if (row) return this.inspect(row, true);
        return {
          id: null,
          subjectId,
          level,
          allowedCidrs: [],
          updatedAt: null,
          isReady: false,
          issue: "CONFIGURATION_MISSING",
        };
      }),
    );
  }

  async save(
    subjectId: string,
    level: PenetrationTestingLevel,
    input: SavePenetrationTestingConfigurationInput,
  ): Promise<PenetrationTestingConfigurationState> {
    requireLevel(level);
    const snapshot = normalizeConfigurationSnapshot(level, input);
    const candidate: PenetrationTestingConfigurationRecord = {
      id: "pending",
      subjectId,
      level,
      updatedAt: new Date(),
      ...snapshot,
    };
    const decision = await this.evaluate(candidate, false);
    if (!decision.ok) throw new BadRequestException(formatIssue(decision));

    const data = {
      allowedCidrs: snapshot.allowedCidrs,
      findingId: snapshot.findingId ?? null,
      attackClass: snapshot.attackClass ?? null,
      maintenanceWindow: snapshot.maintenanceWindow
        ? (snapshot.maintenanceWindow as unknown as Prisma.InputJsonValue)
        : Prisma.DbNull,
      playbookId: snapshot.playbookId ?? null,
      testObjectId: snapshot.testObjectId ?? null,
    };
    const row = await this.prisma.penetrationTestingConfiguration.upsert({
      where: { subjectId_level: { subjectId, level } },
      create: { subjectId, level, ...data },
      update: data,
    });
    return this.inspect(row, true);
  }

  /** Load and validate the current row at the single run admission point. */
  async requireForRun(
    subjectId: string,
    level: PenetrationTestingLevel,
  ): Promise<PenetrationTestingConfigurationRecord> {
    requireLevel(level);
    const row = await this.prisma.penetrationTestingConfiguration.findUnique({
      where: { subjectId_level: { subjectId, level } },
    });
    if (!row) {
      throw new BadRequestException(
        `${level} configuration is missing; save it in target settings before creating a run.`,
      );
    }
    const record = toConfigurationRecord(row);
    const decision = await this.evaluate(record, true);
    if (!decision.ok) {
      throw new BadRequestException(`${level} configuration cannot start a run: ${formatIssue(decision)}`);
    }
    return record;
  }

  /** Validate a run's immutable values without reading the current configuration row. */
  async assertSnapshotForExecution(
    subjectId: string,
    level: PenetrationTestingLevel,
    configurationId: string,
    value: unknown,
  ): Promise<PenetrationTestingConfigurationSnapshot> {
    const snapshot = normalizeConfigurationSnapshot(level, value);
    const candidate: PenetrationTestingConfigurationRecord = {
      id: configurationId,
      subjectId,
      level,
      updatedAt: new Date(0),
      ...snapshot,
    };
    const decision = await this.evaluate(candidate, true, null);
    if (!decision.ok)
      throw new BadRequestException(`Run configuration is no longer executable: ${formatIssue(decision)}`);
    return snapshot;
  }

  private async inspect(row: ConfigurationRow, forRun: boolean): Promise<PenetrationTestingConfigurationState> {
    const record = toConfigurationRecord(row);
    const decision = await this.evaluate(record, forRun);
    return {
      ...record,
      isReady: decision.ok,
      issue: decision.ok ? null : formatIssue(decision),
    };
  }

  private async evaluate(
    configuration: PenetrationTestingConfigurationRecord,
    forRun: boolean,
    cleanupOverride?: Date | null,
  ) {
    const target = await this.prisma.penetrationTestingTarget.findUnique({
      where: { subjectId: configuration.subjectId },
      select: { environment: true, verificationStatus: true, isActive: true },
    });
    if (!target) throw new NotFoundException(`Penetration testing target ${configuration.subjectId} not found`);

    const finding = configuration.findingId
      ? await this.prisma.evaluationFinding.findFirst({
          where: { id: configuration.findingId, subjectId: configuration.subjectId },
          select: { id: true },
        })
      : null;
    const playbook = findPlaybook(configuration.playbookId);
    const testObject =
      configuration.level === "L4" && playbook && configuration.testObjectId
        ? await this.testObjects.findUsable(
            configuration.testObjectId,
            configuration.subjectId,
            playbook.testObjectKind,
            new Date(),
          )
        : null;
    const lastL4CleanupFailedAt =
      cleanupOverride !== undefined
        ? cleanupOverride
        : forRun && configuration.level === "L4"
          ? await this.lastL4CleanupFailedAt(configuration.subjectId)
          : null;

    return evaluatePenetrationTestingGate({
      subjectId: configuration.subjectId,
      level: configuration.level,
      target,
      configuration,
      findingExists: Boolean(finding),
      testObject,
      lastL4CleanupFailedAt,
      now: new Date(),
      forRun,
    });
  }

  private async lastL4CleanupFailedAt(subjectId: string): Promise<Date | null> {
    const latest = await this.prisma.penetrationTestingExecution.findFirst({
      where: { subjectId, level: "L4" },
      orderBy: { startedAt: "desc" },
      select: { outcome: true, startedAt: true },
    });
    return latest?.outcome === "CLEANUP_FAILED" ? latest.startedAt : null;
  }
}

export function toConfigurationSnapshot(row: ConfigurationRow): PenetrationTestingConfigurationSnapshot {
  const snapshot: PenetrationTestingConfigurationSnapshot = { allowedCidrs: row.allowedCidrs };
  if (row.level === "L3") {
    if (row.findingId) snapshot.findingId = row.findingId;
    if (row.attackClass) snapshot.attackClass = row.attackClass;
  }
  if (row.level === "L4") {
    const maintenanceWindow = parseMaintenanceWindow(row.maintenanceWindow);
    if (maintenanceWindow) snapshot.maintenanceWindow = maintenanceWindow;
    if (row.playbookId) snapshot.playbookId = row.playbookId;
    if (row.testObjectId) snapshot.testObjectId = row.testObjectId;
  }
  return snapshot;
}

function toConfigurationRecord(row: ConfigurationRow): PenetrationTestingConfigurationRecord {
  return {
    id: row.id,
    subjectId: row.subjectId,
    level: row.level as PenetrationTestingLevel,
    updatedAt: row.updatedAt,
    ...toConfigurationSnapshot(row),
  };
}

function normalizeConfigurationSnapshot(
  level: PenetrationTestingLevel,
  input: unknown,
): PenetrationTestingConfigurationSnapshot {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new BadRequestException("Configuration must be an object.");
  }
  const value = input as Record<string, unknown>;
  if (!Array.isArray(value.allowedCidrs) || value.allowedCidrs.some((entry) => typeof entry !== "string")) {
    throw new BadRequestException("allowedCidrs must be an array of strings.");
  }
  const snapshot: PenetrationTestingConfigurationSnapshot = {
    allowedCidrs: normalizeCidrs(value.allowedCidrs),
  };

  if (level === "L3") {
    snapshot.findingId = optionalString(value.findingId, "findingId");
    snapshot.attackClass = optionalString(value.attackClass, "attackClass");
    if (!snapshot.findingId || !snapshot.attackClass) {
      throw new BadRequestException("L3 requires both findingId and attackClass.");
    }
  } else if (value.findingId != null || value.attackClass != null) {
    throw new BadRequestException("findingId and attackClass are only valid for L3.");
  }

  if (level === "L4") {
    snapshot.maintenanceWindow = parseMaintenanceWindow(value.maintenanceWindow);
    snapshot.playbookId = optionalString(value.playbookId, "playbookId");
    snapshot.testObjectId = optionalString(value.testObjectId, "testObjectId");
    if (!snapshot.maintenanceWindow || !snapshot.playbookId || !snapshot.testObjectId) {
      throw new BadRequestException("L4 requires maintenanceWindow, playbookId and testObjectId.");
    }
    requireWindow(snapshot.maintenanceWindow);
  } else if (value.maintenanceWindow != null || value.playbookId != null || value.testObjectId != null) {
    throw new BadRequestException("maintenanceWindow, playbookId and testObjectId are only valid for L4.");
  }
  return snapshot;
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

function requireWindow(window: PenetrationTestingMaintenanceWindow): void {
  const start = Date.parse(window.start);
  const end = Date.parse(window.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    throw new BadRequestException("maintenanceWindow.start and .end must be ISO-8601 instants.");
  }
  if (end <= start) throw new BadRequestException("maintenanceWindow.end must be after maintenanceWindow.start.");
}

function parseMaintenanceWindow(value: unknown): PenetrationTestingMaintenanceWindow | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.start !== "string" || typeof record.end !== "string" || typeof record.timezone !== "string") {
    return undefined;
  }
  return { start: record.start, end: record.end, timezone: record.timezone };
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

function formatIssue(decision: { reason: string; detail?: string }): string {
  return `${decision.reason}${decision.detail ? ` (${decision.detail})` : ""}`;
}
