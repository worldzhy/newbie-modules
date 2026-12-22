import { Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { EvaluationRun } from "@generated/prisma/client";
import { EvaluationCriteriaService } from "@modules/evaluation/evaluation-criteria.service";
import { EvaluationFindingService } from "@modules/evaluation/evaluation-finding.service";
import type { ListEvaluationFindingsInput } from "@modules/evaluation/evaluation-finding.service";
import { EvaluationResultService } from "@modules/evaluation/evaluation-result.service";
import type { ListEvaluationResultsInput } from "@modules/evaluation/evaluation-result.service";
import { EvaluationRunService } from "@modules/evaluation/evaluation-run.service";
import type { ListEvaluationRunsInput } from "@modules/evaluation/evaluation-run.service";
import { EvaluationRunnerService } from "@modules/evaluation/evaluation-runner.service";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";

import { PenetrationTestingConfigurationService } from "../configurations/penetration-testing-configuration.service";
import {
  PENETRATION_TESTING_KEY_BY_LEVEL,
  PENETRATION_TESTING_SUBJECT_KIND_WEB_TARGET,
  type PenetrationTestingLevel,
} from "../penetration-testing.constants";
import type { PenetrationTestingRunInputs } from "../ports/penetration-testing.contracts";

export interface StartPenetrationTestingRunInput extends PenetrationTestingRunInputs {
  subjectId: string;
  level: PenetrationTestingLevel;
  requestedBy?: string;
}

/**
 * The penetration-testing dispatch entry for manual and scheduled runs
 * (ADR-078). It is not the only way a run row for this subject kind can be
 * opened — any feature may call the skeleton's `open` — so the gates this
 * service leans on are re-checked on the execution path (ADR-090).
 */
@Injectable()
export class PenetrationTestingRunService {
  private readonly logger = new Logger(PenetrationTestingRunService.name);

  constructor(
    private readonly runner: EvaluationRunnerService,
    private readonly configurations: PenetrationTestingConfigurationService,
    private readonly runs: EvaluationRunService,
    private readonly criteria: EvaluationCriteriaService,
    private readonly results: EvaluationResultService,
    private readonly findings: EvaluationFindingService,
  ) {}

  async startRun(input: StartPenetrationTestingRunInput): Promise<{ runId: string }> {
    const standardKey = PENETRATION_TESTING_KEY_BY_LEVEL[input.level];
    // Admission is one call: scope, level inputs, cleanup recovery and the
    // cross-level mutex are all decided by the gate service (ADR-090), which
    // re-checks the row-reading gates at execution time as well.
    const { configurationId, snapshot } = await this.configurations.requireForRun(input.subjectId, input.level, input);

    const run = await this.runner.open({
      subjectId: input.subjectId,
      requestedBy: input.requestedBy,
      judgmentConfig: {
        standardKey,
        auditId: randomUUID(),
        configurationId,
        configurationSnapshot: snapshot,
      },
    });

    // The failure is only a run fact here. The durable alert belongs to the host,
    // which consumes `evaluation.run-failed` like it does for every other
    // evaluation key, so this feature never depends on alert-center.
    void this.runner.execute(run).catch((error: unknown) => {
      this.logger.error(
        `Penetration-testing run ${run.id} for subject ${input.subjectId} failed: ${getErrorMessage(error)}`,
      );
    });
    return { runId: run.id };
  }

  /** Run history joined with criteria labels and the immutable configuration input. */
  async listRuns(query: Omit<ListEvaluationRunsInput, "kind">) {
    const page = await this.runs.listRuns({ ...query, kind: PENETRATION_TESTING_SUBJECT_KIND_WEB_TARGET });
    const records = page.records as EvaluationRun[];
    const versionIds = [...new Set(records.map((run) => run.ruleSetVersionId))];
    const versions = new Map(
      (await Promise.all(versionIds.map((id) => this.criteria.getVersion(id)))).map((version) => [version.id, version]),
    );
    return {
      ...page,
      records: records.map((run) => {
        const version = versions.get(run.ruleSetVersionId);
        return toRunResponse(run, version?.standardKey ?? "", version?.version ?? "");
      }),
    };
  }

  async getRun(runId: string) {
    const row = await this.runs.findById(runId, PENETRATION_TESTING_SUBJECT_KIND_WEB_TARGET);
    const version = await this.criteria.getVersion(row.ruleSetVersionId);
    return toRunResponse(row, version?.standardKey ?? "", version?.version ?? "");
  }

  listResults(query: ListEvaluationResultsInput) {
    return this.results.listResults({ ...query, kind: PENETRATION_TESTING_SUBJECT_KIND_WEB_TARGET });
  }

  listFindings(query: ListEvaluationFindingsInput) {
    return this.findings.listFindings(query);
  }

  /**
   * Stop a QUEUED or RUNNING run and fence subsequent skeleton writes (ADR-087).
   *
   * The run row is the record of the operator's action. The execution audit row
   * is not touched: this module cannot terminate a scan already inside the
   * runner, so writing `KILLED` here would either be overwritten by the real
   * outcome or erase a completed execution's facts.
   */
  async stopRun(runId: string, operatorId: string, reason?: string): Promise<{ runId: string; status: string }> {
    const run = await this.runs.findById(runId, PENETRATION_TESTING_SUBJECT_KIND_WEB_TARGET);
    if (!run) return { runId, status: "NOT_FOUND" };
    const terminal = ["SUCCEEDED", "FAILED", "CANCELLED"];
    if (terminal.includes(run.status)) {
      return { runId, status: run.status };
    }
    await this.runs.markCancelled(runId, reason ?? `Cancelled by ${operatorId}`);
    return { runId, status: "CANCELLED" };
  }
}

function toRunResponse(run: EvaluationRun, standardKey: string, ruleSetVersion: string) {
  const { judgmentConfig, ...record } = run;
  const config =
    judgmentConfig && typeof judgmentConfig === "object" && !Array.isArray(judgmentConfig)
      ? (judgmentConfig as Record<string, unknown>)
      : {};
  const snapshot = config.configurationSnapshot;
  return {
    ...record,
    standardKey,
    ruleSetVersion,
    configurationId: typeof config.configurationId === "string" ? config.configurationId : null,
    configurationSnapshot:
      snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
        ? (snapshot as Record<string, unknown>)
        : null,
  };
}
