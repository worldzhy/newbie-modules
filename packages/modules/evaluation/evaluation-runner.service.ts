import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { EvaluationRun } from "@generated/prisma/client";
import { EvaluationRunStatus } from "@generated/prisma/client";

import { EvaluationCriteriaService } from "./evaluation-criteria.service";
import {
  EVALUATION_RUN_FAILED_EVENT,
  EVALUATION_RUN_SUCCEEDED_EVENT,
  EvaluationRunEventIdentity,
  EvaluationRunFailedEvent,
  EvaluationRunSucceededEvent,
} from "./evaluation.events";
import { EvaluationFindingService } from "./evaluation-finding.service";
import { EvaluationProviderRegistry } from "./evaluation-provider.registry";
import { EvaluationResultService } from "./evaluation-result.service";
import {
  DEFAULT_EVALUATION_RUN_OPTIONS,
  EvaluationRunOptions,
  EvaluationRunService,
  evaluationRunOptionsToken,
  formatRunError,
  STALE_RUN_ERROR,
  StartEvaluationRunInput,
} from "./evaluation-run.service";
import { EvaluationSubjectService, toSubjectRef } from "./evaluation-subject.service";
import { EvaluationRuleSetVersionRef } from "./ports/evaluation.contracts";
import { EvaluationRunFinishedEvent } from "./ports/observer.port";
import { composeCoverageStats } from "./evaluation-invariants";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";

export interface EvaluationRunOutcome {
  runId: string;
  resultId: string;
  findingIds: string[];
  resolvedFindingCount: number;
}

/**
 * EvaluationRunnerService — the lifecycle every feature gets for free
 * (ADR-020: "implement the four ports and inherit the lifecycle").
 *
 * Order matters: the run row is opened before any work (so concurrency is
 * decided by the database), the result is persisted before the run is marked
 * succeeded, and findings are recorded before absent ones are resolved so a
 * reappearing problem is not closed in the same pass.
 *
 * Liveness is two-sided. A heartbeat keeps the row fresh while the judgment
 * works, so the stale-run reaper never fails a living run; and a fencing check
 * stops this execution if the row was closed or reaped — at the top before any
 * I/O, so a stopped run never reads evidence or touches the subject on the
 * row's behalf, and again before every write, since writing on behalf of a dead
 * run would corrupt the lifecycle.
 *
 * The reaper itself is built in (ADR-038): an unref'd interval started at
 * module init sweeps abandoned active rows globally, fails them and publishes
 * their terminal events — a run whose process died mid-flight can no longer
 * sit RUNNING forever, and the notification channels hear about it.
 */
@Injectable()
export class EvaluationRunnerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EvaluationRunnerService.name);
  private reaper: NodeJS.Timeout | undefined;
  private reapInFlight = false;

  constructor(
    private readonly providers: EvaluationProviderRegistry,
    private readonly subjects: EvaluationSubjectService,
    private readonly criteria: EvaluationCriteriaService,
    private readonly runs: EvaluationRunService,
    private readonly results: EvaluationResultService,
    private readonly findings: EvaluationFindingService,
    private readonly events: EventEmitter2,
    @Optional()
    @Inject(evaluationRunOptionsToken)
    private readonly options: EvaluationRunOptions = {},
  ) {}

  /**
   * The skeleton's stale-run reaper (ADR-038): a plain unref'd interval, so the
   * host assembles nothing and the timer never keeps a process alive.
   */
  onModuleInit(): void {
    const intervalMs = this.options.reapIntervalMs ?? DEFAULT_EVALUATION_RUN_OPTIONS.reapIntervalMs;
    this.reaper = setInterval(() => {
      void this.reapStaleRuns();
    }, intervalMs);
    this.reaper.unref();
  }

  onModuleDestroy(): void {
    if (this.reaper) clearInterval(this.reaper);
  }

  /**
   * One stale-run sweep (ADR-038): fail every abandoned active row, then give
   * each row the same terminal treatment an executed run gets — the
   * `evaluation.run-failed` event and the observer notification both carry the
   * error text the row persists. Public so a host can trigger an out-of-band
   * sweep; the module's own interval calls this too. A failed sweep is logged
   * and the interval keeps going; a sweep still in flight makes the next tick
   * a no-op, since reaping is idempotent and overlap buys nothing.
   */
  async reapStaleRuns(): Promise<void> {
    if (this.reapInFlight) return;
    this.reapInFlight = true;
    try {
      const reaped = await this.runs.reapStaleRuns();
      for (const row of reaped) {
        const error = row.failureReason ?? STALE_RUN_ERROR;
        await this.publishRunTerminal(row, undefined, { status: "FAILED", error });
        await this.notifyRunFinished({
          runId: row.id,
          subjectId: row.subjectId,
          ruleSetVersionId: row.ruleSetVersionId,
          status: "FAILED",
          error,
        });
      }
    } catch (error) {
      this.logger.warn(`Stale-run sweep failed; the next interval tick retries: ${getErrorMessage(error)}`);
    } finally {
      this.reapInFlight = false;
    }
  }

  /**
   * Open the run synchronously and return the RUNNING row.
   *
   * Admission is the part that belongs to the request path: subject existence,
   * rule-set-version applicability and the one-active-run-per-subject-version
   * conflict are all decided by the database here, so a caller dispatching a
   * fire-and-forget run can still answer 400/404/409 before accepting it.
   */
  async open(input: StartEvaluationRunInput): Promise<EvaluationRun> {
    const run = await this.runs.startRun(input);
    await this.runs.markRunning(run.id);
    return this.runs.findById(run.id);
  }

  /** Open then execute in one call — for callers that can await the whole run. */
  async run(input: StartEvaluationRunInput): Promise<EvaluationRunOutcome> {
    return this.execute(await this.open(input));
  }

  /** Execute an already-open run. Errors are the execution's own, never admission's. */
  async execute(running: EvaluationRun): Promise<EvaluationRunOutcome> {
    const startedAt = running.startedAt;
    let identity: EvaluationRunEventIdentity | undefined;

    const heartbeat = setInterval(() => {
      this.runs.touch(running.id).catch((error: unknown) => {
        this.logger.warn(`Heartbeat for evaluation run ${running.id} failed: ${getErrorMessage(error)}`);
      });
    }, this.options.heartbeatIntervalMs ?? DEFAULT_EVALUATION_RUN_OPTIONS.heartbeatIntervalMs);
    heartbeat.unref();

    try {
      // Fence before the first reader: a run the operator stopped (or the reaper
      // closed) while it was still QUEUED must not collect evidence or touch the
      // subject at all. The check sits ahead of every provider call, not just the
      // writes, because evidence collection is where the side effects live
      // (ADR-089 D1).
      await this.runs.assertActive(running.id, startedAt);

      const subject = toSubjectRef(await this.subjects.getSubject(running.subjectId));
      const version = await this.criteria.getVersion(running.ruleSetVersionId);
      const ruleSetVersion: EvaluationRuleSetVersionRef = {
        id: version.id,
        subjectKind: version.subjectKind,
        standardKey: version.standardKey,
        version: version.version,
      };
      identity = {
        runId: running.id,
        subjectId: running.subjectId,
        subjectKind: subject.kind,
        ruleSetVersionId: running.ruleSetVersionId,
        standardKey: version.standardKey,
      };

      const runConfig = (running.judgmentConfig as Record<string, unknown> | null) ?? null;
      const evidence = await this.providers
        .getEvidenceProvider(subject.kind)
        .collect(subject, ruleSetVersion, runConfig);
      const criteria = await this.criteria.listCriteria(ruleSetVersion.id);
      const judgment = await this.providers.getJudgmentPort(subject.kind).judge({
        subject,
        ruleSetVersion,
        criteria,
        evidence: evidence.items,
        runConfig,
      });

      const coverage = composeCoverageStats({
        items: evidence.items,
        evaluatedRefs: judgment.evaluatedRefs,
        declaredUnlinked: evidence.declaredUnlinked,
        skippedBuckets: [evidence.skipped, judgment.skipped],
      });
      if (coverage.problems.length > 0) throw new BadRequestException(coverage.problems);

      await this.runs.assertActive(running.id, startedAt);
      const result = await this.results.createResult({
        runId: running.id,
        evidenceManifest: evidence.items,
        coverageStats: coverage.stats,
        verdicts: judgment.verdicts,
        summary: judgment.summary,
        metadata: judgment.metadata,
      });

      await this.runs.assertActive(running.id, startedAt);
      const findings = await this.findings.recordFindings(
        running,
        judgment.findings,
        evidence.items.map((item) => item.id),
      );

      await this.runs.assertActive(running.id, startedAt);
      // Absence is only evidence when the run could have observed presence
      // (ADR-091 D2): a collection or judgment that dropped material it would
      // need to re-observe a finding leaves absent findings open instead of
      // closing them on the strength of what it did not look at.
      const conclusive = evidence.conclusive !== false && judgment.conclusive !== false;
      const resolvedFindingCount = conclusive ? await this.findings.resolveAbsentFindings(running) : 0;

      await this.runs.assertActive(running.id, startedAt);
      await this.runs.markSucceeded(running.id);
      await this.publishRunTerminal(running, identity, { status: "SUCCEEDED" });
      await this.notifyRunFinished({
        runId: running.id,
        subjectId: running.subjectId,
        ruleSetVersionId: running.ruleSetVersionId,
        status: "SUCCEEDED",
      });
      return {
        runId: running.id,
        resultId: result.id,
        findingIds: findings.map((finding) => finding.id),
        resolvedFindingCount,
      };
    } catch (error) {
      const settlement = await this.settleFailure(running.id, error);
      if (settlement) {
        await this.publishRunTerminal(running, identity, settlement);
        await this.notifyRunFinished({
          runId: running.id,
          subjectId: running.subjectId,
          ruleSetVersionId: running.ruleSetVersionId,
          status: "FAILED",
          error: settlement.error,
        });
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
  }

  /**
   * Close the failure path against the row, not against the code path
   * (ADR-032 D5, ADR-089 D2). What this execution ran into is only a candidate:
   * the operator may have cancelled the run while it was working, and a
   * cancellation is not a run failure — reporting it as one would turn the
   * operator's own stop into an alert on every notification channel.
   *
   * So the row decides. `markFailed` wins the write when the row is still active,
   * and that write's text is what every channel reports. When it conflicts — the
   * reaper or a cancel already closed the row — the stored state is read back:
   * a CANCELLED row settles to nothing, a FAILED row lends its own reason. The
   * original error is the fallback only when the row itself is unreadable, and
   * the caller rethrows it either way, so this path never masks it.
   */
  private async settleFailure(id: string, error: unknown): Promise<{ status: "FAILED"; error: string } | null> {
    try {
      await this.runs.markFailed(id, error);
      return { status: "FAILED", error: formatRunError(error) };
    } catch {
      const run = await this.runs.findById(id).catch(() => null);
      if (run?.status === EvaluationRunStatus.CANCELLED) return null;
      return { status: "FAILED", error: run?.failureReason ?? formatRunError(error) };
    }
  }

  /** The observer is optional auxiliary wiring; its failure never fails a run. */
  private async notifyRunFinished(event: EvaluationRunFinishedEvent): Promise<void> {
    const observer = this.providers.getObserver();
    if (!observer?.onRunFinished) return;
    try {
      await observer.onRunFinished(event);
    } catch (error) {
      this.logger.warn(`EvaluationObserver.onRunFinished failed for run ${event.runId}: ${getErrorMessage(error)}`);
    }
  }

  /**
   * Publish the run's terminal event (ADR-032). This is the only emit site of
   * `evaluation.run-*`; features must not emit their own. The row is already
   * terminal when this runs, and a publish failure is logged, never promoted —
   * an event channel problem must not change what the run concluded.
   */
  private async publishRunTerminal(
    running: EvaluationRun,
    identity: EvaluationRunEventIdentity | undefined,
    outcome: { status: "SUCCEEDED" } | { status: "FAILED"; error: string },
  ): Promise<void> {
    try {
      const resolved = identity ?? (await this.resolveRunIdentity(running));
      if (outcome.status === "FAILED") {
        this.events.emit(EVALUATION_RUN_FAILED_EVENT, {
          ...resolved,
          status: "FAILED",
          error: outcome.error,
        } satisfies EvaluationRunFailedEvent);
        return;
      }
      this.events.emit(EVALUATION_RUN_SUCCEEDED_EVENT, {
        ...resolved,
        status: "SUCCEEDED",
      } satisfies EvaluationRunSucceededEvent);
    } catch (error) {
      this.logger.warn(
        `Terminal event for evaluation run ${running.id} could not be published: ${getErrorMessage(error)}`,
      );
    }
  }

  /**
   * Best-effort identity for a run that failed before subject and version were
   * read. Both rows were verified at admission and the run row references them,
   * so this only fails in a pathological deleted-row state — in which case the
   * failure is logged and the event skipped, never emitted with blanks.
   */
  private async resolveRunIdentity(running: EvaluationRun): Promise<EvaluationRunEventIdentity> {
    const subject = await this.subjects.getSubject(running.subjectId);
    const version = await this.criteria.getVersion(running.ruleSetVersionId);
    return {
      runId: running.id,
      subjectId: running.subjectId,
      subjectKind: subject.kind,
      ruleSetVersionId: running.ruleSetVersionId,
      standardKey: version.standardKey,
    };
  }
}
