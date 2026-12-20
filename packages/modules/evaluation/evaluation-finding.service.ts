import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { EvaluationFinding, EvaluationFindingStatus, EvaluationRun, Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";

import { EvaluationCriteriaService } from "./evaluation-criteria.service";
import { EvaluationProviderRegistry } from "./evaluation-provider.registry";
import { toPersistedSeverity } from "./evaluation-severity.mapping";
import type {
  EvaluationFindingCandidate,
  EvaluationFindingSeverity as FindingSeverity,
} from "./ports/evaluation.contracts";
import { EvaluationFindingChangedEvent } from "./ports/observer.port";
import { validateJudgment } from "./evaluation-invariants";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";

export interface ListEvaluationFindingsInput {
  /** Omitted lists findings across subjects (narrowed by run when given). */
  subjectId?: string;
  /** Narrow to an explicit subject set (host-resolved provenance filters). */
  subjectIds?: readonly string[];
  /** Only findings last observed by this run. */
  runId?: string;
  standardKey?: string;
  status?: EvaluationFindingStatus;
  severity?: FindingSeverity;
  /**
   * Feature-level urgency convention stored at the `urgency` key of the
   * finding's JSON metadata (e.g. security-evaluation's P1..P4 bands).
   * Equality filter on the JSON path; unknown values simply match nothing.
   */
  urgency?: string;
  page?: number;
  pageSize?: number;
}

/**
 * EvaluationFindingService — the assertion lifecycle (ADR-020 D2).
 *
 * A finding outlives the run that produced it: `(subjectId, standardKey,
 * fingerprint)` is its identity, `firstSeenAt` is never rewritten, and it is
 * resolved when a later run of the same standardKey no longer observes it. The
 * standardKey comes from the run's criteria version, so a rerun under a new version
 * of the same standardKey keeps the identity, and one standardKey's run never resolves
 * another standardKey's findings. A suppressed finding keeps its suppression across
 * runs — reappearance must not resurrect it.
 */
@Injectable()
export class EvaluationFindingService {
  private readonly logger = new Logger(EvaluationFindingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly criteria: EvaluationCriteriaService,
    private readonly providers: EvaluationProviderRegistry,
  ) {}

  /**
   * Record the findings of one run. Candidates are validated against the run's
   * criteria first: an assertion must reference an ASSERTION criterion, a
   * SCORED criterion must not smuggle a finding in, and every evidence ref
   * must name a manifest item of the run.
   */
  async recordFindings(
    run: EvaluationRun,
    candidates: readonly EvaluationFindingCandidate[],
    evidenceIds?: readonly string[],
  ) {
    if (candidates.length === 0) return [];

    const criteria = await this.criteria.listCriteria(run.ruleSetVersionId);
    const problems = validateJudgment({
      criteria,
      verdicts: [],
      findings: candidates,
      evidenceIds: evidenceIds ? new Set(evidenceIds) : undefined,
    });
    if (problems.length > 0) throw new BadRequestException(problems);

    const { standardKey } = await this.criteria.getVersion(run.ruleSetVersionId);
    const observedAt = run.startedAt ?? run.createdAt;
    // One allocation read per batch (ADR-081 D2): the starting number is read
    // once and handed out in memory, so a run with many findings pays a single
    // aggregate query. A concurrent writer that lands in the same window is
    // caught by the (subjectId, sequence) unique key and re-read.
    const sequenceCursor: SequenceCursor = { next: await this.nextSequence(run.subjectId) };
    const recorded: EvaluationFinding[] = [];
    for (const candidate of candidates) {
      recorded.push(await this.observe(run, standardKey, candidate, observedAt, sequenceCursor));
    }
    return recorded;
  }

  /**
   * Close findings the run did not observe, scoped to the run's standardKey: a run
   * of one standardKey must never resolve another standardKey's findings. The cutoff is
   * the run's start time: anything last seen before it was absent from this
   * pass. Runs of one subject and version are serialized by the database, but
   * two versions of the same standardKey may legitimately run concurrently — so the
   * close is a compare-and-set on the listed `lastSeenAt`, and a finding that
   * was re-observed or suppressed after the listing is left untouched.
   */
  async resolveAbsentFindings(run: EvaluationRun): Promise<number> {
    const cutoff = run.startedAt ?? run.createdAt;
    const { standardKey } = await this.criteria.getVersion(run.ruleSetVersionId);
    const absent = await this.prisma.evaluationFinding.findMany({
      where: {
        subjectId: run.subjectId,
        standardKey,
        status: EvaluationFindingStatus.OPEN,
        lastSeenAt: { lt: cutoff },
        NOT: { lastSeenRunId: run.id },
      },
      select: { id: true, fingerprint: true, severity: true, lastSeenAt: true },
    });

    let resolvedCount = 0;
    for (const finding of absent) {
      // Compare-and-set per row: resolve only if nothing touched the row since
      // the listing. A human suppression wins (status changed); a concurrent
      // run of another version in the same standardKey that re-observed the finding
      // also wins (lastSeenAt moved) — both leave the row untouched here.
      const resolved = await this.prisma.evaluationFinding.updateMany({
        where: { id: finding.id, status: EvaluationFindingStatus.OPEN, lastSeenAt: finding.lastSeenAt },
        data: { status: EvaluationFindingStatus.RESOLVED, resolvedAt: new Date() },
      });
      if (resolved.count === 0) continue;
      resolvedCount += 1;
      await this.notifyFindingChanged({
        findingId: finding.id,
        subjectId: run.subjectId,
        standardKey,
        fingerprint: finding.fingerprint,
        severity: finding.severity,
        change: "resolved",
      });
    }
    return resolvedCount;
  }

  /**
   * Silence a finding until a human reopens it. The reason is mandatory; the
   * acting actor is not stored (ADR-068 D6) — it is always the requester and
   * the audit log already records it.
   */
  async suppressFinding(id: string, note: string) {
    if (!note.trim()) throw new BadRequestException("A suppression note is required");
    const updated = await this.prisma.evaluationFinding.updateMany({
      where: { id },
      data: {
        status: EvaluationFindingStatus.SUPPRESSED,
        suppressionNote: note,
        suppressedAt: new Date(),
        resolvedAt: null,
      },
    });
    if (updated.count === 0) throw new NotFoundException(`Evaluation finding ${id} not found`);
    const finding = await this.requireFinding(id);
    await this.notifyFindingChanged({
      findingId: finding.id,
      subjectId: finding.subjectId,
      standardKey: finding.standardKey,
      fingerprint: finding.fingerprint,
      severity: finding.severity,
      change: "suppressed",
    });
    return finding;
  }

  /** Return a finding to the open set; the first-seen timestamp is preserved. */
  async reopenFinding(id: string) {
    const updated = await this.prisma.evaluationFinding.updateMany({
      where: { id },
      data: {
        status: EvaluationFindingStatus.OPEN,
        resolvedAt: null,
        suppressionNote: null,
        suppressedAt: null,
      },
    });
    if (updated.count === 0) throw new NotFoundException(`Evaluation finding ${id} not found`);
    const finding = await this.requireFinding(id);
    await this.notifyFindingChanged({
      findingId: finding.id,
      subjectId: finding.subjectId,
      standardKey: finding.standardKey,
      fingerprint: finding.fingerprint,
      severity: finding.severity,
      change: "reopened",
    });
    return finding;
  }

  async getFinding(id: string) {
    const finding = await this.requireFinding(id);
    const [withCode] = await this.withSubjectCode([finding]);
    return withCode;
  }

  async listFindings(query: ListEvaluationFindingsInput) {
    const page = await this.prisma.findManyInManyPages({
      model: Prisma.ModelName.EvaluationFinding,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: {
        where: {
          ...(query.subjectId ? { subjectId: query.subjectId } : {}),
          ...(query.subjectIds ? { subjectId: { in: [...query.subjectIds] } } : {}),
          ...(query.runId ? { lastSeenRunId: query.runId } : {}),
          ...(query.standardKey ? { standardKey: query.standardKey } : {}),
          ...(query.status ? { status: query.status } : {}),
          // Read path goes through the same vocabulary mapping as writes: the
          // two literals are equal today, but a renamed enum member must not
          // turn a filter into a silent no-match.
          ...(query.severity ? { severity: toPersistedSeverity(query.severity) } : {}),
          // Urgency is not a column; it lives in the JSON metadata blob, so the
          // filter goes through a JSON path equality check (JsonB on Postgres).
          ...(query.urgency ? { metadata: { path: ["urgency"], equals: query.urgency } } : {}),
        },
        orderBy: [{ status: "asc" }, { severity: "desc" }, { lastSeenAt: "desc" }],
      },
    });
    return { ...page, records: await this.withSubjectCode(page.records as EvaluationFinding[]) };
  }

  /**
   * The read contract carries the two halves of a finding number separately
   * (ADR-081 D3): `sequence` is a column, `subjectCode` is joined here. The
   * skeleton never formats `CODE-sequence` itself — that is a product decision.
   */
  private async withSubjectCode<T extends { subjectId: string }>(records: readonly T[]) {
    if (records.length === 0) return records.map((record) => ({ ...record, subjectCode: null }));
    const subjectIds = [...new Set(records.map((record) => record.subjectId))];
    const subjects = await this.prisma.evaluationSubject.findMany({
      where: { id: { in: subjectIds } },
      select: { id: true, code: true },
    });
    const codeById = new Map(subjects.map((subject) => [subject.id, subject.code]));
    return records.map((record) => ({ ...record, subjectCode: codeById.get(record.subjectId) ?? null }));
  }

  /** The subject's next running number; the caller hands out the rest in memory. */
  private async nextSequence(subjectId: string): Promise<number> {
    const aggregate = await this.prisma.evaluationFinding.aggregate({
      where: { subjectId },
      _max: { sequence: true },
    });
    return (aggregate._max.sequence ?? 0) + 1;
  }

  private async observe(
    run: EvaluationRun,
    standardKey: string,
    candidate: EvaluationFindingCandidate,
    observedAt: Date,
    sequenceCursor: SequenceCursor,
  ): Promise<EvaluationFinding> {
    const existing = await this.findByFingerprint(run.subjectId, standardKey, candidate.fingerprint);
    if (!existing) return this.createFinding(run, standardKey, candidate, observedAt, sequenceCursor);
    return this.updateFinding(run, existing, candidate, observedAt);
  }

  private async createFinding(
    run: EvaluationRun,
    standardKey: string,
    candidate: EvaluationFindingCandidate,
    observedAt: Date,
    sequenceCursor: SequenceCursor,
  ): Promise<EvaluationFinding> {
    for (let attempt = 0; ; attempt += 1) {
      const sequence = sequenceCursor.next;
      let created: EvaluationFinding;
      try {
        created = await this.prisma.evaluationFinding.create({
          data: {
            subjectId: run.subjectId,
            standardKey,
            fingerprint: candidate.fingerprint,
            criterionKey: candidate.criterionKey,
            sequence,
            severity: toPersistedSeverity(candidate.severity),
            status: EvaluationFindingStatus.OPEN,
            title: candidate.title,
            description: candidate.detail,
            metadata: candidate.metadata as Prisma.InputJsonValue | undefined,
            firstSeenRunId: run.id,
            lastSeenRunId: run.id,
            firstSeenAt: observedAt,
            lastSeenAt: observedAt,
          },
        });
      } catch (error) {
        // Two unique keys can collide here and they mean opposite things: the
        // sequence was taken by a concurrent writer (allocate again), or another
        // writer already created this very finding (fall through to the update
        // path). Telling them apart is mandatory — misreading one as the other
        // would either duplicate a finding or burn the run.
        if (isSequenceConflict(error) && attempt < MAX_SEQUENCE_ALLOCATION_ATTEMPTS) {
          sequenceCursor.next = await this.nextSequence(run.subjectId);
          continue;
        }
        if (isUniqueViolation(error)) {
          const existing = await this.findByFingerprint(run.subjectId, standardKey, candidate.fingerprint);
          if (existing) return this.updateFinding(run, existing, candidate, observedAt);
        }
        throw error;
      }
      sequenceCursor.next = sequence + 1;
      await this.notifyFindingChanged({
        findingId: created.id,
        subjectId: created.subjectId,
        standardKey: created.standardKey,
        fingerprint: created.fingerprint,
        severity: created.severity,
        change: "created",
      });
      return created;
    }
  }

  /**
   * Re-observe an existing finding. `lastSeenAt` is the only fact a later run
   * has that this finding was still there, so it only moves forward: two
   * versions of one standardKey may run concurrently, and the run that started
   * first can finish last (ADR-091 D4).
   *
   * The write is a compare-and-set on the status and the timestamp that were
   * read. Losing it means another writer moved the row, so the row is re-read
   * and the decision is taken again: a suppression that landed meanwhile still
   * wins, a resolution that landed meanwhile is reopened by this observation,
   * and a newer timestamp is never rewound. A suppressed finding stays
   * suppressed — the suppression is a human decision about a known problem, not
   * a cache to be invalidated.
   */
  private async updateFinding(
    run: EvaluationRun,
    existing: EvaluationFinding,
    candidate: EvaluationFindingCandidate,
    observedAt: Date,
  ): Promise<EvaluationFinding> {
    let current = existing;
    for (let attempt = 1; ; attempt += 1) {
      const reopened = current.status === EvaluationFindingStatus.RESOLVED;
      const observation = {
        criterionKey: candidate.criterionKey,
        severity: toPersistedSeverity(candidate.severity),
        title: candidate.title,
        description: candidate.detail,
        metadata: candidate.metadata as Prisma.InputJsonValue | undefined,
        lastSeenRunId: run.id,
        lastSeenAt: current.lastSeenAt > observedAt ? current.lastSeenAt : observedAt,
      };
      const written = await this.prisma.evaluationFinding.updateMany({
        where: { id: current.id, status: current.status, lastSeenAt: current.lastSeenAt },
        data: reopened
          ? {
              ...observation,
              status: EvaluationFindingStatus.OPEN,
              resolvedAt: null,
              suppressionNote: null,
              suppressedAt: null,
            }
          : observation,
      });
      if (written.count === 0) {
        const refreshed = await this.findByFingerprint(run.subjectId, current.standardKey, current.fingerprint);
        if (!refreshed) throw new NotFoundException(`Evaluation finding ${current.id} not found`);
        if (attempt >= MAX_OBSERVATION_ATTEMPTS) {
          throw new ConflictException(`Evaluation finding ${current.id} kept changing while being observed`);
        }
        current = refreshed;
        continue;
      }
      const updated = await this.requireFinding(current.id);
      if (reopened) {
        await this.notifyFindingChanged({
          findingId: updated.id,
          subjectId: updated.subjectId,
          standardKey: updated.standardKey,
          fingerprint: updated.fingerprint,
          severity: updated.severity,
          change: "reopened",
        });
      }
      return updated;
    }
  }

  private async findByFingerprint(subjectId: string, standardKey: string, fingerprint: string) {
    return this.prisma.evaluationFinding.findUnique({
      where: { subjectId_standardKey_fingerprint: { subjectId, standardKey, fingerprint } },
    });
  }

  private async requireFinding(id: string) {
    const finding = await this.prisma.evaluationFinding.findUnique({ where: { id } });
    if (!finding) throw new NotFoundException(`Evaluation finding ${id} not found`);
    return finding;
  }

  /** The observer is optional auxiliary wiring; its failure never fails a run. */
  private async notifyFindingChanged(event: EvaluationFindingChangedEvent): Promise<void> {
    const observer = this.providers.getObserver();
    if (!observer?.onFindingChanged) return;
    try {
      await observer.onFindingChanged(event);
    } catch (error) {
      this.logger.warn(
        `EvaluationObserver.onFindingChanged failed for finding ${event.findingId}: ${getErrorMessage(error)}`,
      );
    }
  }
}

/**
 * The next number to hand out, shared by every finding created in one
 * `recordFindings` call (ADR-081 D2). A cursor rather than a constant because
 * each successful create advances it; a lost race resets it from the database.
 */
interface SequenceCursor {
  next: number;
}

/** A lost allocation race is retried by re-reading the subject's maximum. */
const MAX_SEQUENCE_ALLOCATION_ATTEMPTS = 5;

/** A lost observation race re-reads the row; this many misses means a hot row. */
const MAX_OBSERVATION_ATTEMPTS = 5;

const FINGERPRINT_UNIQUE_CONSTRAINT = "EvaluationFinding_subjectId_standardKey_fingerprint_key";
const SEQUENCE_UNIQUE_CONSTRAINT = "EvaluationFinding_subjectId_sequence_key";

/**
 * Target fields of a P2002, when the driver reports them. `null` means the error
 * is not a unique violation at all; an empty list means "unique violation,
 * target not reported" — the caller then falls back to a fingerprint read.
 */
function uniqueViolationFields(error: unknown): string[] | null {
  if (typeof error !== "object" || error === null) return null;
  const { code, meta, message } = error as { code?: unknown; meta?: { target?: unknown }; message?: unknown };
  if (code !== "P2002") return null;
  const target = meta?.target;
  if (Array.isArray(target)) return target.map(String);
  if (typeof target === "string") return [target];
  if (typeof message === "string") {
    if (message.includes(SEQUENCE_UNIQUE_CONSTRAINT)) return ["subjectId", "sequence"];
    if (message.includes(FINGERPRINT_UNIQUE_CONSTRAINT)) return ["fingerprint"];
  }
  return [];
}

function isUniqueViolation(error: unknown): boolean {
  return uniqueViolationFields(error) !== null;
}

/** The sequence we handed out was taken by a concurrent writer: allocate again. */
function isSequenceConflict(error: unknown): boolean {
  return uniqueViolationFields(error)?.includes("sequence") ?? false;
}
