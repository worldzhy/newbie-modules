import type {
  EvaluationCoverageBucket,
  EvaluationRuleSetVersionRef,
  EvaluationEvidenceItem,
  EvaluationSubjectRef,
} from "./evaluation.contracts";

/**
 * EvidenceProvider (ADR-020 D4) — implemented by the feature, which owns
 * collection (workspace / session / document, asset facts, cloud resources).
 *
 * The host supplies credentials and external access; this port only states what
 * a collected run receives. Whatever the collector could not gather must be
 * reported in `skipped` rather than omitted (D5.2).
 */
export const evidenceProviderToken = (kind: string): string => `EVALUATION_EVIDENCE_PROVIDER:${kind}`;

export interface EvidenceCollection {
  items: EvaluationEvidenceItem[];
  /** Declared material with no fact-layer item backing it. */
  declaredUnlinked: EvaluationCoverageBucket;
  /** Material the collector could not gather, with the reason in `note`. */
  skipped: EvaluationCoverageBucket;
  /**
   * Whether the collection gathered everything a judgment needs to re-observe
   * an existing finding (ADR-091 D2). Defaults to `true`. A collector that
   * dropped material — an evidence budget, a truncated source — must set
   * `false`: the runner then does not resolve absent findings on this run's
   * behalf, because material it never registered could not be looked at.
   * Cut-offs that can never carry a finding (a host listing that only drops
   * paths no earlier run ever registered) stay `true`.
   */
  conclusive?: boolean;
}

export interface EvidenceProvider {
  /**
   * `runConfig` is the opaque per-run feature config stored on the run row
   * (ADR-023/ADR-026), passed verbatim. Features that do not need it simply
   * omit the parameter.
   */
  collect(
    subject: EvaluationSubjectRef,
    ruleSetVersion: EvaluationRuleSetVersionRef,
    runConfig?: Record<string, unknown> | null,
  ): Promise<EvidenceCollection>;
}
