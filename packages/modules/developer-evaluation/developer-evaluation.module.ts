import { Global, Module } from "@nestjs/common";
import { EvaluationModule } from "@modules/evaluation/evaluation.module";
import { criteriaProviderToken } from "@modules/evaluation/ports/criteria.provider";
import { evidenceProviderToken } from "@modules/evaluation/ports/evidence.provider";
import { judgmentPortToken } from "@modules/evaluation/ports/judgment.port";
import { InstallationKindRegistry, InstallationKindWire } from "@modules/security/installation/installation-kind";

import { DeveloperEvaluationController } from "./developer-evaluation.controller";
import { DeveloperEvaluationInstallationController } from "./controllers/installation.controller";
import { DeveloperEvaluationEvidenceController } from "./controllers/evidence.controller";
import { DeveloperEvaluationSettingsService } from "./developer-evaluation-settings.service";
import { DeveloperEvaluationEvidenceService } from "./developer-evaluation-evidence.service";
import { DeveloperEvaluationSessionStore } from "./developer-evaluation-session.store";
import {
  DEVELOPER_EVALUATION_INSTALLATION_ONLINE_THRESHOLD_SECONDS,
  DEVELOPER_EVALUATION_REPORT_INTERVAL_SECONDS,
  DeveloperEvaluationInstallationService,
} from "./developer-evaluation-installation.service";
import { DeveloperEvaluationCriteriaProvider } from "./developer-evaluation-criteria.provider";
import { DeveloperEvaluationEvidenceProvider } from "./developer-evaluation-evidence.provider";
import { DeveloperEvaluationJudgmentService } from "./developer-evaluation-judgment.service";
import { DeveloperEvaluationJudgmentTools } from "./developer-evaluation-judgment.tools";
import { DeveloperEvaluationModelScopeRegistration } from "./developer-evaluation-model-scope";
import { DeveloperEvaluationRunService } from "./developer-evaluation-run.service";
import { DeveloperEvaluationSubjectService } from "./developer-evaluation-subject.service";
import { DEVELOPER_EVALUATION_SUBJECT_KIND } from "./developer-evaluation.constants";

/**
 * DeveloperEvaluationModule (ADR-024) — the first feature on the evaluation
 * skeleton (ADR-020), replacing the frozen predecessor module.
 *
 * The module owns:
 * - cadence settings / home-ground administration and rule-set-version
 *   administration for subject kind "developer",
 * - installation enrollment (one token per evaluatee installation, soft
 *   revocation) and the token-authenticated ingest endpoints
 *   (session index → PG, transcript → ClickHouse),
 * - the three kind-scoped skeleton ports: criteria selection, evidence
 *   collection and the three-phase judgment.
 *
 * The run lifecycle, result immutability and the subject registry belong to
 * the skeleton; this module only implements the ports and the HTTP surface.
 * Port bindings use `useExisting` so the singletons are never duplicated (the
 * registry resolves the ports by token from the global container).
 */
@Global()
@Module({
  imports: [EvaluationModule],
  controllers: [
    DeveloperEvaluationController,
    DeveloperEvaluationInstallationController,
    DeveloperEvaluationEvidenceController,
  ],
  providers: [
    DeveloperEvaluationSettingsService,
    DeveloperEvaluationEvidenceService,
    DeveloperEvaluationSessionStore,
    DeveloperEvaluationInstallationService,
    DeveloperEvaluationCriteriaProvider,
    DeveloperEvaluationEvidenceProvider,
    DeveloperEvaluationJudgmentTools,
    DeveloperEvaluationJudgmentService,
    DeveloperEvaluationRunService,
    DeveloperEvaluationSubjectService,
    DeveloperEvaluationModelScopeRegistration,
    // Kind-scoped skeleton ports for subject kind "developer" (ADR-020 D4).
    {
      provide: criteriaProviderToken(DEVELOPER_EVALUATION_SUBJECT_KIND),
      useExisting: DeveloperEvaluationCriteriaProvider,
    },
    {
      provide: evidenceProviderToken(DEVELOPER_EVALUATION_SUBJECT_KIND),
      useExisting: DeveloperEvaluationEvidenceProvider,
    },
    {
      provide: judgmentPortToken(DEVELOPER_EVALUATION_SUBJECT_KIND),
      useExisting: DeveloperEvaluationJudgmentService,
    },
  ],
  exports: [
    DeveloperEvaluationSettingsService,
    DeveloperEvaluationEvidenceService,
    DeveloperEvaluationSessionStore,
    DeveloperEvaluationInstallationService,
    DeveloperEvaluationRunService,
    DeveloperEvaluationSubjectService,
    criteriaProviderToken(DEVELOPER_EVALUATION_SUBJECT_KIND),
    evidenceProviderToken(DEVELOPER_EVALUATION_SUBJECT_KIND),
    judgmentPortToken(DEVELOPER_EVALUATION_SUBJECT_KIND),
  ],
})
export class DeveloperEvaluationModule {
  constructor(registry: InstallationKindRegistry) {
    // Declare this collector's kind once (ADR-078 decision 3). The claimed
    // token still resolves evaluatee scope through DeveloperEvaluationAgentState.
    registry.register({
      kind: InstallationKindWire.DEVELOPER_EVALUATION,
      endpoint: "/developer-evaluation/evidence/sessions",
      reportIntervalSeconds: DEVELOPER_EVALUATION_REPORT_INTERVAL_SECONDS,
      offlineAfterSeconds: DEVELOPER_EVALUATION_INSTALLATION_ONLINE_THRESHOLD_SECONDS,
      requiresAppKey: false,
      budget: { perKey: { points: 120, durationSeconds: 60 }, scope: "token" },
    });
  }
}
