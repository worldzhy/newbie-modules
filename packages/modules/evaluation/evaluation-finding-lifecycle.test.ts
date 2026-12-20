import assert from "node:assert/strict";
import { test } from "node:test";
import type { EvaluationRun } from "@generated/prisma/client";
import type { PrismaService } from "@devbie/newbie/prisma/prisma.service";

import { EvaluationFindingService } from "./evaluation-finding.service";

/**
 * Behavior-level test for the assertion lifecycle (ADR-020 D2): a finding
 * outlives the run that produced it, keeps its first-seen timestamp, resolves
 * when a later run of the same standardKey no longer observes it, reopens when it
 * reappears, and never lets a re-run overwrite a human suppression.
 *
 * The fake below is the finding table plus the two criteria lookups the service
 * reads; everything else the service asserts is its own contract.
 */

const SUBJECT_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const CRITERION_KEY = "dependency-vulnerability";
const FINGERPRINT = "npm:lodash:GHSA-aaaa-bbbb-cccc";
const EVIDENCE_ID = "pkg:npm:lodash@4.17.20";

interface FakeFindingRow {
  id: string;
  subjectId: string;
  standardKey: string;
  fingerprint: string;
  criterionKey: string;
  sequence: number;
  severity: string;
  status: "OPEN" | "RESOLVED" | "SUPPRESSED";
  title: string;
  description: string | undefined;
  metadata: Record<string, unknown> | undefined;
  firstSeenRunId: string;
  lastSeenRunId: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  resolvedAt: Date | null;
  suppressionNote: string | null;
  suppressedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface FakePrismaOptions {
  /**
   * Runs at the top of `create`, before the fake's own checks: lets a test put a
   * competing row on the table between the sequence read and the write, which is
   * exactly the race the service has to survive.
   */
  beforeCreate?: (data: Omit<FakeFindingRow, "id" | "createdAt" | "updatedAt">, rows: FakeFindingRow[]) => void;
  /**
   * Runs at the top of every `updateMany`, before the fake evaluates the where
   * clause: lets a test change the row between the service's read and its
   * compare-and-set write.
   */
  beforeUpdate?: (rows: FakeFindingRow[]) => void;
}

function fakePrisma(options: FakePrismaOptions = {}) {
  const rows: FakeFindingRow[] = [];
  let nextId = 1;

  const prisma = {
    evaluationFinding: {
      aggregate: async (args: { where: { subjectId: string } }) => {
        const sequences = rows.filter((row) => row.subjectId === args.where.subjectId).map((row) => row.sequence);
        return { _max: { sequence: sequences.length > 0 ? Math.max(...sequences) : null } };
      },
      findUnique: async (args: {
        where: {
          id?: string;
          subjectId_standardKey_fingerprint?: { subjectId: string; standardKey: string; fingerprint: string };
        };
      }) => {
        const unique = args.where.subjectId_standardKey_fingerprint;
        if (unique) {
          return (
            rows.find(
              (row) =>
                row.subjectId === unique.subjectId &&
                row.standardKey === unique.standardKey &&
                row.fingerprint === unique.fingerprint,
            ) ?? null
          );
        }
        return rows.find((row) => row.id === args.where.id) ?? null;
      },
      create: async ({ data }: { data: Omit<FakeFindingRow, "id" | "createdAt" | "updatedAt"> }) => {
        options.beforeCreate?.(data, rows);
        const duplicate = rows.some(
          (row) =>
            row.subjectId === data.subjectId &&
            row.standardKey === data.standardKey &&
            row.fingerprint === data.fingerprint,
        );
        if (duplicate) {
          const error = new Error(
            "Unique constraint failed: EvaluationFinding_subjectId_standardKey_fingerprint_key",
          ) as Error & { code: string };
          error.code = "P2002";
          throw error;
        }
        const takenSequence = rows.some((row) => row.subjectId === data.subjectId && row.sequence === data.sequence);
        if (takenSequence) {
          const error = new Error("Unique constraint failed: EvaluationFinding_subjectId_sequence_key") as Error & {
            code: string;
            meta: { target: string[] };
          };
          error.code = "P2002";
          error.meta = { target: ["subjectId", "sequence"] };
          throw error;
        }
        const row: FakeFindingRow = {
          ...data,
          id: `finding-${nextId++}`,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        rows.push(row);
        return { ...row };
      },
      updateMany: async (args: {
        where: {
          id: string;
          status?: string;
          lastSeenAt?: Date | { lt: Date };
          NOT?: { lastSeenRunId?: string };
        };
        data: Partial<FakeFindingRow>;
      }) => {
        options.beforeUpdate?.(rows);
        const row = rows.find((candidate) => candidate.id === args.where.id);
        if (!row) return { count: 0 };
        if (args.where.status && row.status !== args.where.status) return { count: 0 };
        const lastSeen = args.where.lastSeenAt;
        if (lastSeen instanceof Date) {
          // Compare-and-set on the observed timestamp, the way the real column
          // comparison behaves.
          if (row.lastSeenAt.getTime() !== lastSeen.getTime()) return { count: 0 };
        } else if (lastSeen?.lt && !(row.lastSeenAt < lastSeen.lt)) {
          return { count: 0 };
        }
        Object.assign(row, args.data, { updatedAt: new Date() });
        return { count: 1 };
      },
      findMany: async (args: {
        where: {
          subjectId: string;
          standardKey: string;
          status?: string;
          lastSeenAt?: { lt: Date };
          NOT?: { lastSeenRunId?: string };
        };
        select?: unknown;
      }) => {
        const { where } = args;
        return rows
          .filter(
            (row) =>
              row.subjectId === where.subjectId &&
              row.standardKey === where.standardKey &&
              (!where.status || row.status === where.status) &&
              (!where.lastSeenAt || row.lastSeenAt < where.lastSeenAt.lt) &&
              (!where.NOT?.lastSeenRunId || row.lastSeenRunId !== where.NOT.lastSeenRunId),
          )
          .map((row) => ({ ...row }));
      },
    },
  };

  return { prisma: prisma as unknown as PrismaService, rows };
}

function serviceFor(prisma: PrismaService) {
  const criteria = {
    listCriteria: async () => [{ criterionKey: CRITERION_KEY, kind: "ASSERTION", name: "Known vulnerability" }],
    getVersion: async () => ({ id: VERSION_ID, subjectKind: "repository", standardKey: "npm-osv", version: "1" }),
  };
  const providers = { getObserver: () => undefined };
  return new EvaluationFindingService(prisma, criteria as never, providers as never);
}

function runRow(id: string, startedAt: Date): EvaluationRun {
  return {
    id,
    subjectId: SUBJECT_ID,
    ruleSetVersionId: VERSION_ID,
    status: "RUNNING",
    requestedBy: null,
    judgmentConfig: null,
    failureReason: null,
    startedAt,
    finishedAt: null,
    createdAt: startedAt,
    updatedAt: startedAt,
  } as EvaluationRun;
}

const candidate = {
  criterionKey: CRITERION_KEY,
  fingerprint: FINGERPRINT,
  severity: "HIGH" as const,
  title: "lodash: prototype pollution",
  evidenceRefs: [EVIDENCE_ID],
  metadata: { packageName: "lodash" },
};

test("a finding is created once, kept open across runs, resolved when absent and reopened on reappearance", async () => {
  const { prisma, rows } = fakePrisma();
  const service = serviceFor(prisma);

  const firstRun = runRow("run-1", new Date("2026-01-01T00:00:00.000Z"));
  const [created] = await service.recordFindings(firstRun, [candidate], [EVIDENCE_ID]);
  assert.equal(rows.length, 1);
  assert.equal(created.status, "OPEN");
  assert.equal(created.firstSeenRunId, "run-1");
  assert.deepEqual(created.firstSeenAt, firstRun.startedAt);

  // A second run that still observes the problem keeps the same row and its
  // first-seen timestamp; only the last-seen fields move.
  const secondRun = runRow("run-2", new Date("2026-01-02T00:00:00.000Z"));
  const [reobserved] = await service.recordFindings(secondRun, [candidate], [EVIDENCE_ID]);
  assert.equal(rows.length, 1);
  assert.equal(reobserved.id, created.id);
  assert.equal(reobserved.status, "OPEN");
  assert.deepEqual(reobserved.firstSeenAt, firstRun.startedAt);
  assert.equal(reobserved.lastSeenRunId, "run-2");

  // A later run of the same standardKey that does not observe it resolves it.
  const thirdRun = runRow("run-3", new Date("2026-01-03T00:00:00.000Z"));
  assert.equal(await service.resolveAbsentFindings(thirdRun), 1);
  assert.equal(rows[0].status, "RESOLVED");
  assert.ok(rows[0].resolvedAt instanceof Date);

  // Reappearance reopens it with the original first-seen timestamp.
  const fourthRun = runRow("run-4", new Date("2026-01-04T00:00:00.000Z"));
  const [reopened] = await service.recordFindings(fourthRun, [candidate], [EVIDENCE_ID]);
  assert.equal(reopened.id, created.id);
  assert.equal(reopened.status, "OPEN");
  assert.equal(reopened.resolvedAt, null);
  assert.deepEqual(reopened.firstSeenAt, firstRun.startedAt);
});

test("a run that finishes late cannot rewind lastSeenAt and un-observe a finding (ADR-091 D4)", async () => {
  const { prisma, rows } = fakePrisma();
  const service = serviceFor(prisma);

  const later = runRow("run-later", new Date("2026-01-02T00:00:00.000Z"));
  await service.recordFindings(later, [candidate], [EVIDENCE_ID]);
  assert.deepEqual(rows[0].lastSeenAt, later.startedAt);

  // Two versions of one standardKey run concurrently: this one started first
  // and finishes last, so its observation carries the older timestamp.
  const earlier = runRow("run-earlier", new Date("2026-01-01T00:00:00.000Z"));
  await service.recordFindings(earlier, [candidate], [EVIDENCE_ID]);

  assert.deepEqual(rows[0].lastSeenAt, later.startedAt, "the last-seen clock only moves forward");
  assert.equal(rows[0].lastSeenRunId, "run-earlier");

  // The newer run observed this finding, so its resolve pass must leave it open.
  assert.equal(await service.resolveAbsentFindings(later), 0);
  assert.equal(rows[0].status, "OPEN");
});

test("an observation that loses the compare-and-set re-reads and reopens what another run resolved", async () => {
  let raced = false;
  const { prisma, rows } = fakePrisma({
    beforeUpdate: (currentRows) => {
      if (raced) return;
      raced = true;
      // Another version's run resolves the finding between our read and write.
      currentRows[0].status = "RESOLVED";
      currentRows[0].resolvedAt = new Date("2026-01-01T12:00:00.000Z");
    },
  });
  const service = serviceFor(prisma);

  await service.recordFindings(runRow("run-1", new Date("2026-01-01T00:00:00.000Z")), [candidate], [EVIDENCE_ID]);

  const [reobserved] = await service.recordFindings(
    runRow("run-2", new Date("2026-01-02T00:00:00.000Z")),
    [candidate],
    [EVIDENCE_ID],
  );

  assert.equal(reobserved.status, "OPEN", "an observed finding is open, not resolved");
  assert.equal(rows[0].resolvedAt, null);
  assert.deepEqual(rows[0].lastSeenAt, new Date("2026-01-02T00:00:00.000Z"));
});

test("a suppressed finding stays suppressed when a later run observes it again", async () => {
  const { prisma, rows } = fakePrisma();
  const service = serviceFor(prisma);

  const firstRun = runRow("run-1", new Date("2026-01-01T00:00:00.000Z"));
  await service.recordFindings(firstRun, [candidate], [EVIDENCE_ID]);
  rows[0].status = "SUPPRESSED";
  rows[0].suppressionNote = "Accepted risk for the build toolchain";
  rows[0].suppressedAt = new Date();

  const secondRun = runRow("run-2", new Date("2026-01-02T00:00:00.000Z"));
  await service.recordFindings(secondRun, [candidate], [EVIDENCE_ID]);

  assert.equal(rows[0].status, "SUPPRESSED");
  assert.equal(rows[0].suppressionNote, "Accepted risk for the build toolchain");
  assert.equal(rows[0].lastSeenRunId, "run-2");

  // A suppression also survives a resolve pass in the same standardKey.
  const thirdRun = runRow("run-3", new Date("2026-01-03T00:00:00.000Z"));
  assert.equal(await service.resolveAbsentFindings(thirdRun), 0);
  assert.equal(rows[0].status, "SUPPRESSED");
});

const secondCandidate = {
  ...candidate,
  fingerprint: "npm:express:GHSA-dddd-eeee-ffff",
  title: "express: open redirect",
};

const thirdCandidate = {
  ...candidate,
  fingerprint: "npm:minimist:GHSA-gggg-hhhh-iiii",
  title: "minimist: prototype pollution",
};

test("each finding gets a running number inside its subject, and later observations keep it (ADR-081 D2)", async () => {
  const { prisma, rows } = fakePrisma();
  const service = serviceFor(prisma);

  const firstRun = runRow("run-1", new Date("2026-01-01T00:00:00.000Z"));
  const created = await service.recordFindings(firstRun, [candidate, secondCandidate], [EVIDENCE_ID]);
  assert.deepEqual(
    created.map((finding) => finding.sequence),
    [1, 2],
  );

  // A rerun that still observes both hands out the next number only to the new
  // finding: sequences belong to the finding, not to the run.
  const secondRun = runRow("run-2", new Date("2026-01-02T00:00:00.000Z"));
  const reobserved = await service.recordFindings(
    secondRun,
    [candidate, secondCandidate, thirdCandidate],
    [EVIDENCE_ID],
  );
  assert.deepEqual(
    reobserved.map((finding) => finding.sequence),
    [1, 2, 3],
  );
  assert.equal(rows.length, 3);
});

test("a sequence taken by a concurrent writer is re-allocated instead of failing the run", async () => {
  let raced = false;
  const { prisma, rows } = fakePrisma({
    beforeCreate: (data, currentRows) => {
      if (raced) return;
      raced = true;
      // Another run of the same subject lands the number we were about to use.
      currentRows.push({
        id: "finding-competitor",
        subjectId: data.subjectId,
        standardKey: "npm-osv",
        fingerprint: "npm:other:GHSA-race",
        criterionKey: CRITERION_KEY,
        sequence: data.sequence,
        severity: "HIGH",
        status: "OPEN",
        title: "other: concurrent finding",
        description: undefined,
        metadata: undefined,
        firstSeenRunId: "run-other",
        lastSeenRunId: "run-other",
        firstSeenAt: new Date("2026-01-01T00:00:00.000Z"),
        lastSeenAt: new Date("2026-01-01T00:00:00.000Z"),
        resolvedAt: null,
        suppressionNote: null,
        suppressedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    },
  });
  const service = serviceFor(prisma);

  const [created] = await service.recordFindings(
    runRow("run-1", new Date("2026-01-02T00:00:00.000Z")),
    [candidate],
    [EVIDENCE_ID],
  );

  // The run survives and the finding gets the next free number, not a duplicate.
  assert.equal(created.sequence, 2);
  assert.equal(rows.length, 2);
});
