import { ConflictException, Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { EvaluationRun } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { AlertCenterService } from "@modules/alert-center/alert-center.service";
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
  PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING,
  PENETRATION_TESTING_SUBJECT_KIND_WEB_TARGET,
  type PenetrationTestingLevel,
} from "../penetration-testing.constants";
import type { PenetrationTestingConfigurationSnapshot } from "../ports/penetration-testing.contracts";

export interface StartPenetrationTestingRunInput {
  subjectId: string;
  level: PenetrationTestingLevel;
  requestedBy?: string;
}

/** The only run entry point for manual and scheduled dispatch (ADR-078). */
@Injectable()
export class PenetrationTestingRunService {
  private readonly logger = new Logger(PenetrationTestingRunService.name);

  constructor(
    private readonly runner: EvaluationRunnerService,
    private readonly prisma: PrismaService,
    private readonly alerts: AlertCenterService,
    private readonly configurations: PenetrationTestingConfigurationService,
    private readonly runs: EvaluationRunService,
    private readonly criteria: EvaluationCriteriaService,
    private readonly results: EvaluationResultService,
    private readonly findings: EvaluationFindingService,
  ) {}

  async startRun(input: StartPenetrationTestingRunInput): Promise<{ runId: string }> {
    const standardKey = PENETRATION_TESTING_KEY_BY_LEVEL[input.level];
    const configuration = await this.configurations.requireForRun(input.subjectId, input.level);
    const activeStandardKeys = await this.activeStandardKeys(input.subjectId);
    const conflict =
      input.level === "L4"
        ? activeStandardKeys.length > 0
        : activeStandardKeys.includes(PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING);
    if (conflict) {
      throw new ConflictException(
        `Penetration-testing run refused: ACTIVE_RUN_CONFLICT (${activeStandardKeys.join(", ")})`,
      );
    }

    const configurationSnapshot: PenetrationTestingConfigurationSnapshot = {
      allowedCidrs: configuration.allowedCidrs,
      ...(input.level === "L3"
        ? { findingId: configuration.findingId as string, attackClass: configuration.attackClass as string }
        : {}),
      ...(input.level === "L4"
        ? {
            maintenanceWindow: configuration.maintenanceWindow,
            playbookId: configuration.playbookId as string,
            testObjectId: configuration.testObjectId as string,
          }
        : {}),
    };
    const run = await this.runner.open({
      subjectId: input.subjectId,
      requestedBy: input.requestedBy,
      judgmentConfig: {
        standardKey,
        auditId: randomUUID(),
        configurationId: configuration.id,
        configurationSnapshot,
      },
    });

    const runAlertKey = `${input.subjectId}:${standardKey}`;
    // A new run entering RUNNING resolves any earlier run-failed alert for the
    // same subject+key — the retry signals the subject is still being monitored.
    void this.alerts
      .resolve({ source: "penetration-testing", alertKey: runAlertKey, scopeId: input.subjectId })
      .catch(() => {});
    void this.runner.execute(run).catch((error: unknown) => {
      const errorText = getErrorMessage(error);
      this.logger.error(`Penetration-testing run ${run.id} for subject ${input.subjectId} failed: ${errorText}`);
      void this.alerts
        .raise({
          source: "penetration-testing",
          alertKey: runAlertKey,
          scopeId: input.subjectId,
          severity: "medium",
          labels: { standardKey, level: input.level },
          data: { runId: run.id, error: errorText.slice(0, 200) },
        })
        .catch((alertError: unknown) => {
          this.logger.error(`Failed to raise penetration-testing run-failed alert: ${getErrorMessage(alertError)}`);
        });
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

  /** Stop a QUEUED or RUNNING run and fence subsequent runner writes. */
  async stopRun(runId: string, operatorId: string, reason?: string): Promise<{ runId: string; status: string }> {
    const run = await this.runs.findById(runId, PENETRATION_TESTING_SUBJECT_KIND_WEB_TARGET);
    if (!run) return { runId, status: "NOT_FOUND" };
    const terminal = ["SUCCEEDED", "FAILED", "CANCELLED"];
    if (terminal.includes(run.status)) {
      return { runId, status: run.status };
    }
    const cancelReason = reason ?? `Cancelled by ${operatorId}`;
    await this.runs.markCancelled(runId, cancelReason);
    const auditId =
      typeof run.judgmentConfig === "object" && run.judgmentConfig
        ? String((run.judgmentConfig as Record<string, unknown>).auditId ?? "")
        : "";
    if (auditId) {
      await this.prisma.penetrationTestingExecution.updateMany({
        where: { auditId },
        data: { outcome: "KILLED", killedAt: new Date(), killReason: cancelReason, finishedAt: new Date() },
      });
    }
    return { runId, status: "CANCELLED" };
  }

  private async activeStandardKeys(subjectId: string): Promise<string[]> {
    const active = await this.prisma.evaluationRun.findMany({
      where: { subjectId, status: { in: ["QUEUED", "RUNNING"] } },
      select: { ruleSetVersionId: true },
    });
    if (active.length === 0) return [];
    const versions = await this.prisma.evaluationRuleSetVersion.findMany({
      where: { id: { in: active.map((run) => run.ruleSetVersionId) } },
      select: { standardKey: true },
    });
    return [...new Set(versions.map((version) => version.standardKey))];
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
