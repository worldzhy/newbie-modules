import { createHash } from "node:crypto";

import type {
  EvaluationCoverageBucket,
  EvaluationCoverageStats,
  EvaluationCriterionRef,
  EvaluationEvidenceItem,
  EvaluationFindingCandidate,
  EvaluationVerdict,
} from "./ports/evaluation.contracts";
import { isSeverity } from "./evaluation-severity.util";

/**
 * The executable form of ADR-020 D5. Every rule here is pure so it can be
 * tested without a database, and every service that persists a snapshot runs
 * these checks before writing.
 *
 * Validation functions return the list of problems instead of throwing: the
 * service layer decides the transport-level reaction, the skeleton decides what
 * is legal.
 */

/**
 * Stable serialization: object keys sorted at every depth, dates as ISO
 * strings, undefined dropped. Two manifests with equal content hash to the same
 * bytes regardless of key order.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalize);
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    if (record[key] === undefined) continue;
    sorted[key] = canonicalize(record[key]);
  }
  return sorted;
}

/** SHA-256 over the canonical manifest (ADR-020 D5.1). */
export function hashManifest(manifest: readonly EvaluationEvidenceItem[]): string {
  return createHash("sha256").update(canonicalJson(manifest), "utf8").digest("hex");
}

/** A version is editable only while it is a draft (ADR-020 D5.5). */
export function isRuleSetVersionMutable(publishedAt: Date | null | undefined): boolean {
  return publishedAt === null || publishedAt === undefined;
}

export interface ComposeCoverageInput {
  /** Evidence collected for the run, used to attribute evaluated ids to sources. */
  items: readonly EvaluationEvidenceItem[];
  /** Evidence ids the judgment examined. */
  evaluatedRefs: readonly string[];
  declaredUnlinked: EvaluationCoverageBucket;
  /**
   * Skipped buckets of the run: collector first, then judgment budget. A
   * bucket that references manifest material MUST carry `items` — ids left
   * out fall into `unconsumed`, double-counting the material as both
   * "cut off" and "needed by no rule".
   */
  skippedBuckets: readonly (EvaluationCoverageBucket | undefined)[];
}

export interface ComposeCoverageResult {
  stats: EvaluationCoverageStats;
  /**
   * Evaluated refs that name no collected item. Non-empty means the judgment
   * examined material that is not in the manifest — the caller must reject the
   * run rather than archive an unattributable coverage claim.
   */
  problems: string[];
}

/**
 * Compose the four coverage buckets of a result (ADR-020 D5.2, ADR-037 D7).
 * The evaluated bucket is derived from what the judgment actually examined,
 * never asserted by the caller; skipped buckets are merged so no source of
 * dropped material can disappear; unconsumed is the manifest minus evaluated
 * minus skipped — material registered but needed by no rule of this
 * standardKey. An evaluated ref unknown to the manifest is reported as a
 * problem instead of being silently bucketed under an "unknown" source.
 */
export function composeCoverageStats(input: ComposeCoverageInput): ComposeCoverageResult {
  const evaluatedRefs = [...new Set(input.evaluatedRefs)];
  const evaluatedSet = new Set(evaluatedRefs);
  const byId = new Map(input.items.map((item) => [item.id, item]));
  const bySource: Record<string, number> = {};
  const problems: string[] = [];
  for (const ref of evaluatedRefs) {
    const item = byId.get(ref);
    if (!item) {
      problems.push(`evaluated ref ${ref} is not part of the collected evidence`);
      continue;
    }
    bySource[item.source] = (bySource[item.source] ?? 0) + 1;
  }

  const skippedIds = new Set<string>();
  for (const bucket of input.skippedBuckets) {
    for (const id of bucket?.items ?? []) skippedIds.add(id);
  }
  const unconsumedItems: string[] = [];
  const unconsumedBySource: Record<string, number> = {};
  for (const item of input.items) {
    if (evaluatedSet.has(item.id) || skippedIds.has(item.id)) continue;
    unconsumedItems.push(item.id);
    unconsumedBySource[item.source] = (unconsumedBySource[item.source] ?? 0) + 1;
  }
  const unconsumed: EvaluationCoverageBucket = { total: unconsumedItems.length };
  if (unconsumedItems.length > 0) {
    unconsumed.bySource = unconsumedBySource;
    unconsumed.items = unconsumedItems;
  }

  return {
    stats: {
      evaluated: { total: evaluatedRefs.length, bySource, items: evaluatedRefs },
      declaredUnlinked: normalizeBucket(input.declaredUnlinked),
      skipped: mergeBuckets(input.skippedBuckets),
      unconsumed,
    },
    problems,
  };
}

function normalizeBucket(bucket: EvaluationCoverageBucket): EvaluationCoverageBucket {
  const normalized: EvaluationCoverageBucket = { total: bucket.total };
  if (bucket.bySource) normalized.bySource = { ...bucket.bySource };
  if (bucket.note) normalized.note = bucket.note;
  if (bucket.items) normalized.items = [...bucket.items];
  return normalized;
}

function mergeBuckets(buckets: readonly (EvaluationCoverageBucket | undefined)[]): EvaluationCoverageBucket {
  const present = buckets.filter((bucket): bucket is EvaluationCoverageBucket => Boolean(bucket));
  if (present.length === 0) return { total: 0 };
  const merged: EvaluationCoverageBucket = { total: 0 };
  const bySource: Record<string, number> = {};
  const items: string[] = [];
  const notes: string[] = [];
  for (const bucket of present) {
    merged.total += bucket.total;
    for (const [source, count] of Object.entries(bucket.bySource ?? {})) {
      bySource[source] = (bySource[source] ?? 0) + count;
    }
    if (bucket.items) items.push(...bucket.items);
    if (bucket.note) notes.push(bucket.note);
  }
  if (Object.keys(bySource).length > 0) merged.bySource = bySource;
  // Not deduplicated: one entry per skipped count. items.length never exceeds
  // the summed total, but it can be smaller: a host cut-off aggregates many
  // files into one count (ADR-054), so those files never produced ids.
  if (items.length > 0) merged.items = items;
  if (notes.length > 0) merged.note = notes.join("; ");
  return merged;
}

/**
 * Problems that make a coverage snapshot unacceptable (ADR-020 D5.2, ADR-091
 * D3). The buckets describe what a run examined, so the checks derive the facts
 * from the archived manifest instead of trusting the caller: with
 * `manifestIds`, evaluated items are attributed to collected material,
 * `unconsumed` must be exactly the manifest minus evaluated minus skipped, and
 * no id may be counted twice. Without `manifestIds` only the self-describing
 * rules apply (counts versus listed ids, uniqueness, overlap).
 *
 * `skipped` keeps ADR-054's aggregate form — a host cut-off may count files it
 * never listed, so `total` may exceed `items.length`. `evaluated` has no such
 * form: an examined item always has an id, and a bare count would also skip the
 * manifest attribution below.
 */
export function validateCoverageStats(stats: EvaluationCoverageStats, manifestIds?: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  for (const name of ["evaluated", "declaredUnlinked", "skipped", "unconsumed"] as const) {
    const bucket = stats?.[name];
    if (!bucket) {
      problems.push(`coverageStats.${name} is required`);
      continue;
    }
    problems.push(...validateBucket(name, bucket));
  }

  const evaluatedIds = stats?.evaluated?.items ?? [];
  if (stats?.evaluated) {
    if (stats.evaluated.total > 0 && evaluatedIds.length === 0) {
      problems.push("coverageStats.evaluated must list the examined item ids");
    }
    if (evaluatedIds.length > 0 && evaluatedIds.length !== stats.evaluated.total) {
      problems.push(`coverageStats.evaluated lists ${evaluatedIds.length} ids but total is ${stats.evaluated.total}`);
    }
    problems.push(...duplicateIds("evaluated", evaluatedIds));
  }

  const skippedIds = [...new Set(stats?.skipped?.items ?? [])];
  problems.push(...duplicateIds("skipped", stats?.skipped?.items ?? []));
  const evaluatedSet = new Set(evaluatedIds);
  for (const id of skippedIds) {
    if (evaluatedSet.has(id)) problems.push(`coverageStats.skipped lists ${id} which the judgment also evaluated`);
  }

  if (manifestIds) {
    for (const ref of evaluatedIds) {
      if (!manifestIds.has(ref)) {
        problems.push(`coverageStats.evaluated references ${ref} which is not in the manifest`);
      }
    }
    problems.push(...validateUnconsumed(stats?.unconsumed, manifestIds, evaluatedSet, new Set(skippedIds)));
  }
  return problems;
}

function duplicateIds(name: string, ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) problems.push(`coverageStats.${name} lists ${id} more than once`);
    seen.add(id);
  }
  return problems;
}

/**
 * Unconsumed is derived, not declared: exactly the manifest material neither
 * examined nor dropped. A caller cannot hide material by asserting a smaller
 * remainder than the other two buckets leave over.
 */
function validateUnconsumed(
  bucket: EvaluationCoverageBucket | undefined,
  manifestIds: ReadonlySet<string>,
  evaluated: ReadonlySet<string>,
  skipped: ReadonlySet<string>,
): string[] {
  if (!bucket) return []; // the required-bucket loop already reported it
  const expected = [...manifestIds].filter((id) => !evaluated.has(id) && !skipped.has(id)).sort();
  const declared = [...(bucket.items ?? [])].sort();
  const matches =
    bucket.total === expected.length &&
    declared.length === expected.length &&
    expected.every((id, index) => id === declared[index]);
  if (matches) return [];
  return [
    `coverageStats.unconsumed must be exactly the ${expected.length} manifest item(s) neither evaluated nor skipped; got total ${bucket.total} with ${declared.length} listed`,
  ];
}

function validateBucket(name: string, bucket: EvaluationCoverageBucket): string[] {
  const problems: string[] = [];
  if (!Number.isInteger(bucket.total) || bucket.total < 0) {
    problems.push(`coverageStats.${name}.total must be a non-negative integer`);
  }
  if (bucket.bySource) {
    const sum = Object.values(bucket.bySource).reduce((total, count) => total + count, 0);
    if (sum !== bucket.total) {
      problems.push(`coverageStats.${name}.bySource sums to ${sum}, expected ${bucket.total}`);
    }
  }
  // Skipped material is the case D5.2 exists for: a count alone is not an
  // explanation, and the dropped items must be identifiable.
  if (name === "skipped" && bucket.total > 0) {
    if (!bucket.note) problems.push("coverageStats.skipped requires a note explaining the cut-off");
    if (!bucket.items || bucket.items.length === 0) {
      problems.push("coverageStats.skipped must list the dropped item ids");
    }
  }
  // The host never listed the paths of files it cut by budget or a truncated
  // tree, so it aggregates them into one count per reason (ADR-054). A total
  // larger than the id list is therefore legitimate; an id that outnumbers the
  // total is the defect — it was registered without being counted.
  if (name === "skipped" && bucket.items && bucket.items.length > bucket.total) {
    problems.push(`coverageStats.skipped.items lists ${bucket.items.length} ids but total is ${bucket.total}`);
  }
  if (name === "declaredUnlinked" && bucket.total > 0 && !bucket.note) {
    problems.push("coverageStats.declaredUnlinked requires a note explaining the gap");
  }
  return problems;
}

/**
 * Judgment consistency: verdicts belong to SCORED criteria, findings belong to
 * ASSERTION criteria, and every reference resolves inside the version
 * (ADR-020 D2). Findings stay out of the result, so a scored criterion cannot
 * smuggle one in and vice versa. When `evidenceIds` is given, every
 * `evidenceRefs` entry of a verdict or finding must name a manifest item —
 * citing material that was never collected is a judgment defect.
 *
 * Enum-typed fields are checked at runtime too: the judgment comes from feature
 * code across a port boundary, so a garbage severity or confidence must be a
 * 400 here, not a database error at insert time.
 */
const CONFIDENCES = new Set(["high", "medium", "low"]);

export function validateJudgment(input: {
  criteria: readonly EvaluationCriterionRef[];
  verdicts: readonly EvaluationVerdict[];
  findings: readonly EvaluationFindingCandidate[];
  /** Ids of the run's manifest items; when set, evidence refs must resolve. */
  evidenceIds?: ReadonlySet<string>;
}): string[] {
  const problems: string[] = [];
  const criteria = new Map(input.criteria.map((criterion) => [criterion.criterionKey, criterion]));

  const seenVerdicts = new Set<string>();
  for (const verdict of input.verdicts) {
    const criterion = criteria.get(verdict.criterionKey);
    if (!criterion) {
      problems.push(`verdict ${verdict.criterionKey} is not a criterion of the version`);
      continue;
    }
    if (criterion.kind !== "SCORED") {
      problems.push(`verdict ${verdict.criterionKey} targets ASSERTION criterion`);
    }
    if (seenVerdicts.has(verdict.criterionKey)) {
      problems.push(`verdict ${verdict.criterionKey} appears more than once`);
    }
    seenVerdicts.add(verdict.criterionKey);
    if (!Number.isFinite(verdict.score)) {
      problems.push(`verdict ${verdict.criterionKey} has a non-finite score`);
    }
    if (!CONFIDENCES.has(verdict.confidence)) {
      problems.push(`verdict ${verdict.criterionKey} has an unknown confidence "${verdict.confidence}"`);
    }
    const { included, skipped } = verdict.coverage ?? {};
    if (!Number.isInteger(included) || included < 0 || !Number.isInteger(skipped) || skipped < 0) {
      problems.push(`verdict ${verdict.criterionKey} coverage must hold non-negative integer included/skipped counts`);
    }
    if (input.evidenceIds) {
      for (const ref of verdict.evidenceRefs) {
        if (!input.evidenceIds.has(ref)) {
          problems.push(`verdict ${verdict.criterionKey} references unknown evidence ${ref}`);
        }
      }
    }
  }

  const seenFindings = new Set<string>();
  for (const finding of input.findings) {
    const criterion = criteria.get(finding.criterionKey);
    if (!criterion) {
      problems.push(`finding ${finding.criterionKey} is not a criterion of the version`);
      continue;
    }
    if (criterion.kind !== "ASSERTION") {
      problems.push(`finding ${finding.criterionKey} targets SCORED criterion`);
    }
    if (!finding.fingerprint) {
      problems.push(`finding for ${finding.criterionKey} has an empty fingerprint`);
    }
    if (!isSeverity(finding.severity)) {
      problems.push(`finding ${finding.fingerprint} has an unknown severity "${finding.severity}"`);
    }
    const identity = `${finding.criterionKey}/${finding.fingerprint}`;
    if (seenFindings.has(identity)) {
      problems.push(`finding ${identity} appears more than once`);
    }
    seenFindings.add(identity);
    if (input.evidenceIds) {
      for (const ref of finding.evidenceRefs ?? []) {
        if (!input.evidenceIds.has(ref)) {
          problems.push(`finding ${finding.criterionKey} references unknown evidence ${ref}`);
        }
      }
    }
  }

  return problems;
}
