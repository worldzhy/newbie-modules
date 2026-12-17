import { HttpException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { EvaluationResultService, ListEvaluationResultsInput } from "@modules/evaluation/evaluation-result.service";
import {
  EvaluationRunService,
  ListEvaluationRunsInput,
  StartEvaluationRunInput,
} from "@modules/evaluation/evaluation-run.service";
import { EvaluationRunnerService } from "@modules/evaluation/evaluation-runner.service";
import { EvaluationSubjectService } from "@modules/evaluation/evaluation-subject.service";
import { DEVELOPER_EVALUATION_SUBJECT_KIND, DEVELOPER_EVALUATION_SUBJECT_TYPE } from "./developer-evaluation.constants";
import { DeveloperEvaluationSettingsService } from "./developer-evaluation-settings.service";

export interface StartDeveloperEvaluationRunInput {
  /** The member to evaluate; the subject row is registered lazily (ADR-026 D2). */
  developerId: string;
  requestedBy?: string;
  /** Opaque per-run judgment config (ADR-023), e.g. modelScope for multi-model runs. */
  config?: Record<string, unknown>;
}

/** Thin façade over the evaluation skeleton's run lifecycle and read services. */
@Injectable()
export class DeveloperEvaluationRunService {
  private readonly logger = new Logger(DeveloperEvaluationRunService.name);

  constructor(
    private readonly runner: EvaluationRunnerService,
    private readonly runs: EvaluationRunService,
    private readonly results: EvaluationResultService,
    private readonly subjects: EvaluationSubjectService,
    private readonly settings: DeveloperEvaluationSettingsService,
    private readonly prisma: PrismaService,
  ) {}

  /** Derive the immutable window and open the run synchronously; only execution is detached. */
  async startRun(input: StartDeveloperEvaluationRunInput): Promise<string> {
    const { cadence, window } = await this.settings.getSettings();
    const user = await this.prisma.user.findUnique({
      where: { id: input.developerId },
      select: { id: true, name: true, email: true },
    });
    if (!user) throw new NotFoundException(`User ${input.developerId} not found`);

    const subject = await this.subjects.getOrCreateSubject({
      subjectType: DEVELOPER_EVALUATION_SUBJECT_TYPE,
      kind: DEVELOPER_EVALUATION_SUBJECT_KIND,
      subjectKey: user.id,
      displayName: user.name ?? user.email ?? user.id,
    });

    const built: StartEvaluationRunInput = {
      subjectId: subject.id,
      requestedBy: input.requestedBy,
      judgmentConfig: {
        ...input.config,
        cadence,
        window: { key: window.key, start: window.start.toISOString(), end: window.end.toISOString() },
      },
    };
    const run = await this.runner.open(built);
    void this.runner.execute(run).catch((error: unknown) => {
      const detail =
        error instanceof HttpException
          ? JSON.stringify(error.getResponse())
          : error instanceof Error
            ? error.message
            : String(error);
      this.logger.error(`Evaluation run ${run.id} for subject ${subject.id} failed: ${detail}`);
    });
    return run.id;
  }

  listRuns(query: ListEvaluationRunsInput) {
    return this.runs.listRuns({ ...query, kind: DEVELOPER_EVALUATION_SUBJECT_KIND });
  }

  getRun(id: string) {
    return this.runs.findById(id, DEVELOPER_EVALUATION_SUBJECT_KIND);
  }

  listResults(query: ListEvaluationResultsInput) {
    return this.results.listResults({ ...query, kind: DEVELOPER_EVALUATION_SUBJECT_KIND });
  }

  getResult(id: string) {
    return this.results.getResult(id, DEVELOPER_EVALUATION_SUBJECT_KIND);
  }

  getResultForRun(runId: string) {
    return this.results.getResultForRun(runId, DEVELOPER_EVALUATION_SUBJECT_KIND);
  }
}
