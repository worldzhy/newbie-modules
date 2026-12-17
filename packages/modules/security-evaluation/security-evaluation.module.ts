import { Global, Module } from "@nestjs/common";
import { EvaluationModule } from "@modules/evaluation/evaluation.module";
import { criteriaProviderToken } from "@modules/evaluation/ports/criteria.provider";
import { evidenceProviderToken } from "@modules/evaluation/ports/evidence.provider";
import { judgmentPortToken } from "@modules/evaluation/ports/judgment.port";

import { SecurityEvaluationAssetService } from "./assets/security-evaluation-asset.service";
import { SecurityEvaluationWebOriginService } from "./assets/security-evaluation-web-origin.service";
import { SecurityEvaluationCriteriaProvider } from "./criteria/security-evaluation-criteria.provider";
import { SecurityEvaluationCriteriaSeed } from "./criteria/security-evaluation-criteria.seed";
import { SecurityEvaluationAwsConfigEvidenceProvider } from "./evidence/security-evaluation-aws-config-evidence.provider";
import { SecurityEvaluationCodeScanExcerptService } from "./evidence/security-evaluation-code-scan-excerpt.service";
import { SecurityEvaluationEvidenceProvider } from "./evidence/security-evaluation-evidence.provider";
import { SecurityEvaluationWebPostureEvidenceProvider } from "./evidence/security-evaluation-web-posture-evidence.provider";
import { AwsSecurityBulletinsAdapter } from "./knowledge/adapters/aws-security-bulletins.adapter";
import { BleepingComputerAdapter } from "./knowledge/adapters/bleeping-computer.adapter";
import { CisaKevAdapter } from "./knowledge/adapters/cisa-kev.adapter";
import { FreeBufAdapter } from "./knowledge/adapters/freebuf.adapter";
import { GitHubSecurityAdvisoryAdapter } from "./knowledge/adapters/github-security-advisory.adapter";
import { GitHubSecurityBlogAdapter } from "./knowledge/adapters/github-security-blog.adapter";
import { TheHackerNewsAdapter } from "./knowledge/adapters/the-hacker-news.adapter";
import { SECURITY_EVALUATION_KNOWLEDGE_SOURCE_ADAPTERS } from "./knowledge/adapters/source-adapter.port";
import { SecurityEvaluationKnowledgeService } from "./knowledge/security-evaluation-knowledge.service";
import { SecurityEvaluationAwsConfigJudgment } from "./judgment/aws-config/security-evaluation-aws-config.judgment";
import { SecurityEvaluationCodeScanMechanism } from "./judgment/code-scan/security-evaluation-code-scan.mechanism";
import { SecurityEvaluationCodeScanModelScopeRegistration } from "./judgment/code-scan/security-evaluation-code-scan-model-scope";
import { securityEvaluationCodeScanVerdictCacheToken } from "./judgment/code-scan/security-evaluation-code-scan-verdict-cache.port";
import { SecurityEvaluationDependencyJudgment } from "./judgment/dependency/security-evaluation-dependency.judgment";
import { SecurityEvaluationOsvClient } from "./judgment/dependency/security-evaluation-osv.client";
import { SecurityEvaluationIntelJudgment } from "./judgment/intel/security-evaluation-intel.judgment";
import { SecurityEvaluationIntelMatchService } from "./judgment/intel/security-evaluation-intel-match.service";
import { securityEvaluationIntelNegativeCacheToken } from "./judgment/intel/security-evaluation-intel-negative-cache.port";
import { SecurityEvaluationIntelModelScopeRegistration } from "./judgment/intel/security-evaluation-intel-model-scope";
import { SecurityEvaluationIntelReRanker } from "./judgment/intel/security-evaluation-intel-re-ranker";
import { SecurityEvaluationWebPostureJudgment } from "./judgment/web-posture/security-evaluation-web-posture.judgment";
import { SecurityEvaluationJudgmentService } from "./judgment/security-evaluation-judgment.service";
import { SECURITY_EVALUATION_JUDGMENT_MECHANISMS } from "./judgment/security-evaluation-mechanism";
import { SecurityEvaluationCodeScanVerdictCacheRepository } from "./persistence/security-evaluation-code-scan-verdict-cache.repository";
import { SecurityEvaluationIntelNegativeCacheRepository } from "./persistence/security-evaluation-intel-negative-cache.repository";
import { SecurityEvaluationReportService } from "./reporting/security-evaluation-report.service";
import { SecurityEvaluationRetentionService } from "./security-evaluation-retention.service";
import { SecurityEvaluationController } from "./security-evaluation.controller";
import { SecurityEvaluationRunService } from "./security-evaluation-run.service";
import {
  SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT,
  SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY,
  SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN,
} from "./security-evaluation.constants";

/**
 * SecurityEvaluationModule (ADR-022) — the security feature on the evaluation
 * skeleton (ADR-020), shipped as the second feature after developer-evaluation.
 *
 * Slice 1 owns the asset inventory, the dependency criteria and the DEPENDENCY
 * judgment; slice 2 (ADR-027) adds the AWS_CONFIG mechanism: the CIS AWS
 * Foundations criteria for subject kind "aws-account", its evidence provider
 * and its rulebook judgment, dispatched by standardKey through the same judgment
 * service. INTEL arrives in a later slice with its own standardKey dispatch.
 * ADR-046 turns that dispatch into a mechanism registry: each key declares a
 * mechanism list, executed in parallel and merged under a single contract.
 *
 * The run lifecycle, result immutability, finding lifecycle and subject registry
 * belong to the skeleton; this module only implements the ports and the HTTP
 * surface. Port bindings use `useExisting` so the singletons are never
 * duplicated (the registry resolves the ports by token from the global
 * container).
 *
 * `SECURITY_EVALUATION_REPOSITORY_ACCESS`,
 * `SECURITY_EVALUATION_REPOSITORY_SNAPSHOT_ACCESS` (ADR-054) and
 * `SECURITY_EVALUATION_AWS_CONFIG_ACCESS` are intentionally not bound
 * here: the host binds them (nightwatch uses its github and aws-identity
 * modules). An unbound port fails the run with a wiring error rather than
 * silently reporting a clean result.
 *
 * `SECURITY_EVALUATION_VERIFICATION_FETCH_ACCESS` (ADR-044) is optional and
 * only needed by deployments that register web origins; the port is injected
 * optionally so a host without web origins boots unchanged.
 *
 * `SECURITY_EVALUATION_WEB_PROBE_ACCESS` (ADR-066 §3) is also optional at
 * assembly time: only deployments that evaluate web origins must bind it, and
 * running a web-origin evaluation without it fails with a wiring error instead
 * of reporting a clean result. The same holds for
 * `SECURITY_EVALUATION_REPOSITORY_ACCESS` and the AWS configuration port.
 */
@Global()
@Module({
  imports: [EvaluationModule],
  controllers: [SecurityEvaluationController],
  providers: [
    SecurityEvaluationAssetService,
    SecurityEvaluationWebOriginService,
    SecurityEvaluationCriteriaSeed,
    SecurityEvaluationCriteriaProvider,
    SecurityEvaluationEvidenceProvider,
    SecurityEvaluationAwsConfigEvidenceProvider,
    SecurityEvaluationWebPostureEvidenceProvider,
    SecurityEvaluationOsvClient,
    SecurityEvaluationDependencyJudgment,
    SecurityEvaluationAwsConfigJudgment,
    SecurityEvaluationIntelModelScopeRegistration,
    SecurityEvaluationIntelReRanker,
    SecurityEvaluationIntelMatchService,
    SecurityEvaluationIntelNegativeCacheRepository,
    SecurityEvaluationIntelJudgment,
    SecurityEvaluationCodeScanMechanism,
    SecurityEvaluationCodeScanModelScopeRegistration,
    SecurityEvaluationCodeScanExcerptService,
    SecurityEvaluationCodeScanVerdictCacheRepository,
    SecurityEvaluationWebPostureJudgment,
    SecurityEvaluationRetentionService,
    SecurityEvaluationJudgmentService,
    // The dispatcher's mechanism set (ADR-046): each key's declared mechanisms
    // are looked up here, so a new key or dimension is a registry data change.
    {
      provide: SECURITY_EVALUATION_JUDGMENT_MECHANISMS,
      useFactory: (
        dependency: SecurityEvaluationDependencyJudgment,
        awsConfig: SecurityEvaluationAwsConfigJudgment,
        intel: SecurityEvaluationIntelJudgment,
        codeScan: SecurityEvaluationCodeScanMechanism,
        webPosture: SecurityEvaluationWebPostureJudgment,
      ) => [dependency, awsConfig, intel, codeScan, webPosture],
      inject: [
        SecurityEvaluationDependencyJudgment,
        SecurityEvaluationAwsConfigJudgment,
        SecurityEvaluationIntelJudgment,
        SecurityEvaluationCodeScanMechanism,
        SecurityEvaluationWebPostureJudgment,
      ],
    },
    {
      provide: securityEvaluationIntelNegativeCacheToken,
      useExisting: SecurityEvaluationIntelNegativeCacheRepository,
    },
    {
      provide: securityEvaluationCodeScanVerdictCacheToken,
      useExisting: SecurityEvaluationCodeScanVerdictCacheRepository,
    },
    SecurityEvaluationRunService,
    SecurityEvaluationReportService,
    SecurityEvaluationKnowledgeService,
    // Knowledge source adapters (ADR-039): ported from threat-intelligence.
    GitHubSecurityAdvisoryAdapter,
    CisaKevAdapter,
    AwsSecurityBulletinsAdapter,
    GitHubSecurityBlogAdapter,
    FreeBufAdapter,
    TheHackerNewsAdapter,
    BleepingComputerAdapter,
    {
      provide: SECURITY_EVALUATION_KNOWLEDGE_SOURCE_ADAPTERS,
      useFactory: (
        ghsa: GitHubSecurityAdvisoryAdapter,
        cisa: CisaKevAdapter,
        aws: AwsSecurityBulletinsAdapter,
        ghblog: GitHubSecurityBlogAdapter,
        freebuf: FreeBufAdapter,
        thn: TheHackerNewsAdapter,
        bleeping: BleepingComputerAdapter,
      ) => [ghsa, cisa, aws, ghblog, freebuf, thn, bleeping],
      inject: [
        GitHubSecurityAdvisoryAdapter,
        CisaKevAdapter,
        AwsSecurityBulletinsAdapter,
        GitHubSecurityBlogAdapter,
        FreeBufAdapter,
        TheHackerNewsAdapter,
        BleepingComputerAdapter,
      ],
    },
    // Kind-scoped skeleton ports (ADR-020 D4). One judgment dispatcher serves
    // all kinds; the standardKey on the criteria version routes the mechanism.
    {
      provide: criteriaProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY),
      useExisting: SecurityEvaluationCriteriaProvider,
    },
    {
      provide: criteriaProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT),
      useExisting: SecurityEvaluationCriteriaProvider,
    },
    {
      provide: criteriaProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN),
      useExisting: SecurityEvaluationCriteriaProvider,
    },
    {
      provide: evidenceProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY),
      useExisting: SecurityEvaluationEvidenceProvider,
    },
    {
      provide: evidenceProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT),
      useExisting: SecurityEvaluationAwsConfigEvidenceProvider,
    },
    {
      provide: evidenceProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN),
      useExisting: SecurityEvaluationWebPostureEvidenceProvider,
    },
    {
      provide: judgmentPortToken(SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY),
      useExisting: SecurityEvaluationJudgmentService,
    },
    {
      provide: judgmentPortToken(SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT),
      useExisting: SecurityEvaluationJudgmentService,
    },
    {
      provide: judgmentPortToken(SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN),
      useExisting: SecurityEvaluationJudgmentService,
    },
  ],
  exports: [
    SecurityEvaluationAssetService,
    SecurityEvaluationWebOriginService,
    SecurityEvaluationRunService,
    SecurityEvaluationReportService,
    SecurityEvaluationKnowledgeService,
    SecurityEvaluationRetentionService,
    criteriaProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY),
    criteriaProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT),
    criteriaProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN),
    evidenceProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY),
    evidenceProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT),
    evidenceProviderToken(SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN),
    judgmentPortToken(SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY),
    judgmentPortToken(SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT),
    judgmentPortToken(SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN),
  ],
})
export class SecurityEvaluationModule {}
