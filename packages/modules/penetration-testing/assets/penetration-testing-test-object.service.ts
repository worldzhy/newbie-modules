import { BadRequestException, Injectable } from "@nestjs/common";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";

import {
  PENETRATION_TESTING_TEST_OBJECT_KINDS,
  type PenetrationTestingTestObjectKind,
} from "../penetration-testing.constants";

export interface CreatePenetrationTestingTestObjectInput {
  subjectId: string;
  kind: PenetrationTestingTestObjectKind;
  locator: Record<string, unknown>;
  cleanupLocator?: Record<string, unknown>;
  disposable: boolean;
  createdBy: string;
  expiresAt: Date;
}

export interface PenetrationTestingTestObjectRecord {
  id: string;
  subjectId: string;
  kind: PenetrationTestingTestObjectKind;
  locator: Record<string, unknown>;
  cleanupLocator: Record<string, unknown> | null;
  disposable: boolean;
  createdBy: string;
  expiresAt: Date;
}

/** Disposable objects usable by the fixed L4 playbooks (ADR-078). */
@Injectable()
export class PenetrationTestingTestObjectService {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: CreatePenetrationTestingTestObjectInput): Promise<PenetrationTestingTestObjectRecord> {
    const kind = requireKind(input.kind);
    const createdBy = input.createdBy?.trim();
    if (!createdBy) throw new BadRequestException("createdBy is required.");
    requireLocator(input.locator, "locator");
    if (input.cleanupLocator !== undefined) requireLocator(input.cleanupLocator, "cleanupLocator");
    if (!(input.expiresAt instanceof Date) || Number.isNaN(input.expiresAt.getTime())) {
      throw new BadRequestException("expiresAt must be a valid date.");
    }
    if (input.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException("expiresAt must be in the future.");
    }

    const row = await this.prisma.penetrationTestingTestObject.create({
      data: {
        subjectId: input.subjectId,
        kind,
        locator: input.locator as Prisma.InputJsonValue,
        ...(input.cleanupLocator !== undefined
          ? { cleanupLocator: input.cleanupLocator as Prisma.InputJsonValue }
          : {}),
        disposable: input.disposable,
        createdBy,
        expiresAt: input.expiresAt,
      },
    });
    return toTestObjectRecord(row);
  }

  async list(subjectId: string): Promise<PenetrationTestingTestObjectRecord[]> {
    const rows = await this.prisma.penetrationTestingTestObject.findMany({
      where: { subjectId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(toTestObjectRecord);
  }

  /** A usable object belongs to the target and playbook kind, is disposable and has not expired. */
  async findUsable(
    id: string,
    subjectId: string,
    kind: PenetrationTestingTestObjectKind,
    now: Date,
  ): Promise<PenetrationTestingTestObjectRecord | null> {
    const row = await this.prisma.penetrationTestingTestObject.findFirst({
      where: { id, subjectId, kind, disposable: true, expiresAt: { gt: now } },
    });
    return row ? toTestObjectRecord(row) : null;
  }
}

function requireKind(value: string): PenetrationTestingTestObjectKind {
  if (!(PENETRATION_TESTING_TEST_OBJECT_KINDS as readonly string[]).includes(value)) {
    throw new BadRequestException(
      `Test object kind '${value}' is not supported; expected ${PENETRATION_TESTING_TEST_OBJECT_KINDS.join(", ")}.`,
    );
  }
  return value as PenetrationTestingTestObjectKind;
}

function requireLocator(value: Record<string, unknown>, field: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length === 0) {
    throw new BadRequestException(`${field} must be a non-empty object.`);
  }
}

function toTestObjectRecord(row: {
  id: string;
  subjectId: string;
  kind: string;
  locator: Prisma.JsonValue;
  cleanupLocator: Prisma.JsonValue;
  disposable: boolean;
  createdBy: string;
  expiresAt: Date;
}): PenetrationTestingTestObjectRecord {
  return {
    id: row.id,
    subjectId: row.subjectId,
    kind: row.kind as PenetrationTestingTestObjectKind,
    locator: asObject(row.locator),
    cleanupLocator: row.cleanupLocator ? asObject(row.cleanupLocator) : null,
    disposable: row.disposable,
    createdBy: row.createdBy,
    expiresAt: row.expiresAt,
  };
}

function asObject(value: Prisma.JsonValue): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
