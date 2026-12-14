/**
 * Value shapes shared by the four evaluation ports (ADR-020 D4) and by the
 * services that persist them.
 *
 * Everything here is feature-neutral and host-neutral: no host vocabulary. A
 * feature describes its subjects, evidence and judgments in these shapes; the
 * skeleton stores them and enforces the invariants.
 */

/**
 * The finding-severity vocabulary (ADR-020 D4). This union is the type source
 * of truth: features and the judgment layer name severities without touching
 * persistence. The stored Prisma enum mirrors these values; the evaluation
 * module maps between the two at the Prisma boundary
 * (evaluation-severity.mapping.ts) and a test asserts they cannot drift.
 */
export type EvaluationFindingSeverity = "INFO" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

/**
 * Shape every host must produce for a subject code (ADR-081 D1). It lives next
 * to the descriptor so hosts can validate their own input with the same rule the
 * skeleton enforces, instead of each inventing a shape.
 */
export const EVALUATION_SUBJECT_CODE_PATTERN = /^[A-Z0-9]{2,4}$/;

/**
 * A subject as its feature describes it (ADR-068, ADR-069). Identity is
 * `(subjectType, kind, subjectKey)`; `subjectType` is the feature key that owns
 * the subject, and `subjectKey` is the feature's stable natural identity inside
 * the kind — the skeleton never derives any of them.
 *
 * `credentialRef` is an opaque pointer to host-held credentials, captured at
 * registration time when evaluating the subject requires them. The skeleton
 * stores it verbatim and threads it onto the subject ref; resolving it is the
 * host's business, and omitting it on a later submission never clears a
 * previously stored value.
 */
export interface EvaluationSubjectDescriptor {
  subjectType: string;
  kind: string;
  subjectKey: string;
  displayName: string;
  /**
   * Human-reference code prefixed to this subject's finding numbers (ADR-081),
   * e.g. `"XYZ"` for `XYZ-2`. Same nature as `displayName`: mutable, optional,
   * never part of the identity. Omitted means "leave the stored value alone";
   * `null` clears it.
   */
  code?: string | null;
  metadata?: Record<string, unknown>;
  credentialRef?: string | null;
}

/** A stored subject, detached from Prisma. */
export interface EvaluationSubjectRef {
  id: string;
  subjectType: string;
  kind: string;
  subjectKey: string;
  displayName: string;
  /** Human-reference code prefixed to finding numbers; null when not assigned. */
  code?: string | null;
  /** Opaque host-side credential pointer registered at ingest; null when none. */
  credentialRef?: string | null;
}

/** A published criteria version, detached from Prisma. */
export interface EvaluationRuleSetVersionRef {
  id: string;
  subjectKind: string;
  standardKey: string;
  version: string;
}

export type EvaluationCriterionKind = "SCORED" | "ASSERTION";

/** One criterion of a version, in the shape the judgment port consumes. */
export interface EvaluationCriterionRef {
  criterionKey: string;
  kind: EvaluationCriterionKind;
  name: string;
  metadata?: Record<string, unknown> | null;
}

/** One piece of material a run is judged from. */
export interface EvaluationEvidenceItem {
  /** Stable inside the run; verdicts and findings reference it. */
  id: string;
  /** Evidence layer, e.g. "knowledge" | "declared" — feature-defined. */
  layer: string;
  /** Feature-defined origin, e.g. "workspace" | "lockfile" | "aws-account". */
  source: string;
  summary: string;
  observedAt: Date;
  refs?: string[];
  payload?: Record<string, unknown>;
}

/**
 * One coverage bucket. `total > 0` requires an explanation (`note`) and, for
 * skipped material, the dropped item ids — ADR-020 D5.2 forbids silently
 * dropping evidence.
 */
export interface EvaluationCoverageBucket {
  total: number;
  bySource?: Record<string, number>;
  note?: string;
  items?: string[];
}

/**
 * The coverage contract of a result: what was judged, what was declared but
 * could not be linked to fact-layer material, what a budget cut off, and what
 * no rule in this evaluation key consumed (ADR-020 D5.2, ADR-037 D7).
 */
export type EvaluationCoverageStats = {
  evaluated: EvaluationCoverageBucket;
  declaredUnlinked: EvaluationCoverageBucket;
  skipped: EvaluationCoverageBucket;
  /**
   * Manifest items the judgment did not consume — derived by the skeleton as
   * manifest minus evaluated minus skipped, so "registered but no rule needed
   * it" is distinguishable from "cut off" and "judged".
   */
  unconsumed: EvaluationCoverageBucket;
};

export type EvaluationConfidence = "high" | "medium" | "low";

/** A verdict is the product of a SCORED criterion (ADR-020 D2). */
export interface EvaluationVerdict {
  criterionKey: string;
  score: number;
  confidence: EvaluationConfidence;
  coverage: { included: number; skipped: number; note?: string };
  evidenceRefs: string[];
  rationale: string;
  unresolved?: string[];
}

/** A finding candidate is the product of an ASSERTION criterion (ADR-020 D2). */
export interface EvaluationFindingCandidate {
  criterionKey: string;
  /** Feature-defined stable identity of the problem inside its subject. */
  fingerprint: string;
  severity: EvaluationFindingSeverity;
  title: string;
  detail?: string;
  evidenceRefs?: string[];
  metadata?: Record<string, unknown>;
}
