import { BadRequestException, Injectable } from "@nestjs/common";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";

import {
  type PenetrationTestingExecutionOutcome,
  type PenetrationTestingLevel,
} from "../penetration-testing.constants";
import type { PenetrationTestingExecutionSnapshot } from "../ports/penetration-testing.contracts";

/** Upper bound of one executions page; the list echoes the effective size. */
const MAX_PAGE_SIZE = 200;

export interface RecordPenetrationTestingExecutionInput {
  /** Generated before the run opens and carried in `judgmentConfig.auditId`. */
  auditId: string;
  /** The RUNNING skeleton run this collection belongs to. */
  runId: string;
  subjectId: string;
  level: PenetrationTestingLevel;
  standardKey: string;
  configurationId: string;
  snapshot: PenetrationTestingExecutionSnapshot;
  startedAt: Date;
}

/**
 * PenetrationTestingExecutionService — the feature's own execution audit row
 * (ADR-075 §3, ADR-087).
 *
 * Written inside `collect`, right after the executor returns — and, for the L4
 * action, once before it starts — not at run end: a judgment error or a killed
 * process must not erase the record of what was touched. `finish` writes the
 * outcome the executor reported, and it is the only writer of one: stopping a
 * run cancels the run row, it never rewrites what the execution actually did.
 */
@Injectable()
export class PenetrationTestingExecutionService {
  constructor(private readonly prisma: PrismaService) {}

  async record(input: RecordPenetrationTestingExecutionInput): Promise<void> {
    await this.prisma.penetrationTestingExecution.upsert({
      where: { auditId: input.auditId },
      create: {
        auditId: input.auditId,
        runId: input.runId,
        subjectId: input.subjectId,
        level: input.level,
        standardKey: input.standardKey,
        configurationId: input.configurationId,
        snapshot: input.snapshot as unknown as Prisma.InputJsonValue,
        startedAt: input.startedAt,
        outcome: "FAILED",
      },
      update: {
        // The row keeps the instant the execution was first registered: for L4
        // that is the action's start, which is what the recovery gate compares
        // against the scope's last save.
        snapshot: input.snapshot as unknown as Prisma.InputJsonValue,
      },
    });
  }

  async finish(
    auditId: string,
    input: { outcome: PenetrationTestingExecutionOutcome; requestCount: number; finishedAt?: Date },
  ): Promise<void> {
    const finishedAt = input.finishedAt ?? new Date();
    await this.prisma.penetrationTestingExecution.updateMany({
      where: { auditId },
      data: {
        outcome: input.outcome,
        requestCount: input.requestCount,
        finishedAt,
        ...(input.outcome === "KILLED" ? { killedAt: finishedAt } : {}),
      },
    });
  }

  async findByAuditId(auditId: string) {
    return this.prisma.penetrationTestingExecution.findUnique({ where: { auditId } });
  }

  async findByRunId(runId: string) {
    return this.prisma.penetrationTestingExecution.findUnique({ where: { runId } });
  }

  async listBySubject(subjectId: string, take = 50) {
    return this.prisma.penetrationTestingExecution.findMany({
      where: { subjectId },
      orderBy: { startedAt: "desc" },
      take,
    });
  }

  /**
   * Generic list with optional filters, newest first. Pagination follows the
   * skeleton's 0-based `page`/`pageSize` contract; the page size is capped and
   * the effective values are returned so a client can page without guessing.
   */
  async list(input: {
    subjectId?: string;
    runId?: string;
    level?: PenetrationTestingLevel;
    outcome?: PenetrationTestingExecutionOutcome;
    page?: number;
    pageSize?: number;
  }) {
    const where: Prisma.PenetrationTestingExecutionWhereInput = {};
    if (input.subjectId) where.subjectId = input.subjectId;
    if (input.runId) where.runId = input.runId;
    if (input.level) where.level = input.level;
    if (input.outcome) where.outcome = input.outcome;
    const page = input.page ?? 0;
    const pageSize = Math.min(input.pageSize ?? 20, MAX_PAGE_SIZE);
    if (page < 0 || pageSize <= 0) {
      throw new BadRequestException("The minimum page is 0 and the pageSize must be larger than 0.");
    }
    const [records, total] = await this.prisma.$transaction([
      this.prisma.penetrationTestingExecution.findMany({
        where,
        orderBy: { startedAt: "desc" },
        take: pageSize,
        skip: page * pageSize,
      }),
      this.prisma.penetrationTestingExecution.count({ where }),
    ]);
    return { records, total, page, pageSize };
  }
}
