import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canonicalJson,
  composeCoverageStats,
  hashManifest,
  isRuleSetVersionMutable,
  validateCoverageStats,
  validateJudgment,
} from "./evaluation-invariants";
import type {
  EvaluationCoverageStats,
  EvaluationCriterionRef,
  EvaluationEvidenceItem,
  EvaluationFindingCandidate,
  EvaluationVerdict,
} from "./ports/evaluation.contracts";

/**
 * Contract tests for the ADR-020 D5 invariants that are decided before a write.
 *
 * The two remaining invariants are enforced elsewhere and are verified
 * separately: snapshot immutability by the absence of any update path on
 * EvaluationResultService, and run concurrency by the partial unique index the
 * consumer migration declares in raw SQL (Prisma cannot express it).
 */

const EVIDENCE: EvaluationEvidenceItem[] = [
  {
    id: "e1",
    layer: "fact",
    source: "lockfile",
    summary: "lodash 4.17.20",
    observedAt: new Date("2026-10-01T00:00:00Z"),
  },
  {
    id: "e2",
    layer: "fact",
    source: "lockfile",
    summary: "express 4.18.2",
    observedAt: new Date("2026-10-01T00:00:00Z"),
  },
  {
    id: "e3",
    layer: "declared",
    source: "document",
    summary: "design note",
    observedAt: new Date("2026-10-01T00:00:00Z"),
  },
];

const BASE_COVERAGE: EvaluationCoverageStats = {
  evaluated: { total: 0 },
  declaredUnlinked: { total: 0 },
  skipped: { total: 0 },
  unconsumed: { total: 0 },
};

const MANIFEST_IDS = new Set(EVIDENCE.map((item) => item.id));

describe("manifest content hash (ADR-020 D5.1)", () => {
  it("hashes equal content to the same value regardless of key order", () => {
    const a = [{ id: "e1", layer: "fact", source: "lockfile", summary: "x", observedAt: "2026-10-01T00:00:00.000Z" }];
    const b = [{ source: "lockfile", summary: "x", observedAt: "2026-10-01T00:00:00.000Z", layer: "fact", id: "e1" }];

    assert.equal(canonicalJson(a), canonicalJson(b));
    assert.equal(
      hashManifest(a as unknown as EvaluationEvidenceItem[]),
      hashManifest(b as unknown as EvaluationEvidenceItem[]),
    );
  });

  it("changes when the snapshot changes — a rerun cannot reuse an old hash", () => {
    const first = hashManifest(EVIDENCE);
    const second = hashManifest(EVIDENCE.slice(0, 2));

    assert.match(first, /^[0-9a-f]{64}$/);
    assert.notEqual(first, second);
  });
});

describe("criteria version publication (ADR-020 D5.5)", () => {
  it("keeps drafts editable and freezes published versions", () => {
    assert.equal(isRuleSetVersionMutable(null), true);
    assert.equal(isRuleSetVersionMutable(undefined), true);
    assert.equal(isRuleSetVersionMutable(new Date("2026-10-01T00:00:00Z")), false);
  });
});

describe("coverage composition (ADR-020 D5.2)", () => {
  it("derives the evaluated bucket from what the judgment examined, not from a caller count", () => {
    const { stats, problems } = composeCoverageStats({
      items: EVIDENCE,
      evaluatedRefs: ["e1", "e2", "e2"],
      declaredUnlinked: { total: 1, note: "design note has no fact link" },
      skippedBuckets: [],
    });

    assert.deepEqual(problems, []);
    assert.equal(stats.evaluated.total, 2);
    assert.deepEqual(stats.evaluated.bySource, { lockfile: 2 });
    assert.deepEqual(stats.evaluated.items, ["e1", "e2"]);
    assert.equal(stats.skipped.total, 0);
    // e3 was registered but consumed by nothing — it is not evaluated, not skipped.
    assert.equal(stats.unconsumed.total, 1);
    assert.deepEqual(stats.unconsumed.bySource, { document: 1 });
    assert.deepEqual(stats.unconsumed.items, ["e3"]);
  });

  it("buckets manifest material a judgment did not consume as unconsumed (ADR-037 D7)", () => {
    const { stats, problems } = composeCoverageStats({
      items: EVIDENCE,
      evaluatedRefs: ["e1"],
      declaredUnlinked: { total: 0 },
      skippedBuckets: [{ total: 1, note: "registry unreachable", items: ["e2"] }],
    });

    assert.deepEqual(problems, []);
    // e3 is in the manifest, neither evaluated nor skipped: it lands in the
    // unconsumed bucket, which is how "registered but unneeded" stays visible.
    assert.deepEqual(stats.unconsumed, { total: 1, bySource: { document: 1 }, items: ["e3"] });
  });

  it("reports an evaluated ref that names no collected item instead of bucketing it as unknown", () => {
    const { stats, problems } = composeCoverageStats({
      items: EVIDENCE,
      evaluatedRefs: ["e1", "ghost"],
      declaredUnlinked: { total: 0 },
      skippedBuckets: [],
    });

    assert.ok(problems.some((problem) => problem.includes("ghost")));
    assert.deepEqual(stats.evaluated.bySource, { lockfile: 1 });
  });

  it("merges collector and judgment cut-offs instead of letting one overwrite the other", () => {
    const { stats, problems } = composeCoverageStats({
      items: EVIDENCE,
      evaluatedRefs: ["e1"],
      declaredUnlinked: { total: 0 },
      skippedBuckets: [
        { total: 1, note: "registry unreachable", items: ["e2"] },
        { total: 2, note: "judgment budget", items: ["e3", "e4"] },
      ],
    });

    assert.deepEqual(problems, []);
    assert.equal(stats.skipped.total, 3);
    assert.deepEqual(stats.skipped.items, ["e2", "e3", "e4"]);
    assert.match(stats.skipped.note ?? "", /registry unreachable/);
    assert.match(stats.skipped.note ?? "", /judgment budget/);
  });

  it("rejects a skipped bucket that counts cut-off material without naming it", () => {
    const silent = { ...BASE_COVERAGE, skipped: { total: 3 } };
    const problems = validateCoverageStats(silent);

    assert.ok(problems.some((problem) => problem.includes("note")));
    assert.ok(problems.some((problem) => problem.includes("dropped item ids")));
  });

  it("rejects a skipped bucket that lists more ids than its total counts", () => {
    const mismatched = { ...BASE_COVERAGE, skipped: { total: 3, note: "budget", items: ["e1", "e2", "e3", "e4"] } };
    const problems = validateCoverageStats(mismatched);

    assert.ok(problems.some((problem) => problem.includes("lists 4 ids but total is 3")));
  });

  it("accepts a skipped total larger than its id list because a host cut-off aggregates unlisted files", () => {
    // ADR-054: files over the budget or hidden by a truncated tree are one
    // count per reason, so the host cannot produce a per-file id for them.
    const aggregated = {
      ...BASE_COVERAGE,
      skipped: { total: 339, note: "over file budget (304 file(s))", items: ["e2"] },
    };
    const problems = validateCoverageStats(aggregated);

    assert.deepEqual(problems, []);
  });

  it("rejects evaluated items that are not part of the archived manifest", () => {
    const stats = {
      ...BASE_COVERAGE,
      evaluated: { total: 2, bySource: { lockfile: 2 }, items: ["e1", "ghost"] },
    };
    const problems = validateCoverageStats(stats, new Set(EVIDENCE.map((item) => item.id)));

    assert.ok(problems.some((problem) => problem.includes("ghost") && problem.includes("not in the manifest")));
  });

  it("rejects an evaluated count that names no examined items", () => {
    // A judgment has no aggregated form (ADR-054's aggregation belongs to host
    // cut-offs), so a bare count hides which material was judged — and it also
    // skips the manifest attribution check entirely.
    const silent = { ...BASE_COVERAGE, evaluated: { total: 2, bySource: { lockfile: 2 } } };
    const problems = validateCoverageStats(silent, MANIFEST_IDS);

    assert.ok(problems.some((problem) => problem.includes("must list the examined item ids")));
  });

  it("rejects an evaluated item list that disagrees with its total", () => {
    const mismatched = {
      ...BASE_COVERAGE,
      evaluated: { total: 3, bySource: { lockfile: 3 }, items: ["e1", "e2"] },
      unconsumed: { total: 1, bySource: { document: 1 }, items: ["e3"] },
    };
    const problems = validateCoverageStats(mismatched, MANIFEST_IDS);

    assert.ok(problems.some((problem) => problem.includes("lists 2 ids but total is 3")));
  });

  it("rejects material counted as both evaluated and skipped", () => {
    const doubled = {
      ...BASE_COVERAGE,
      evaluated: { total: 1, bySource: { lockfile: 1 }, items: ["e1"] },
      skipped: { total: 1, note: "budget", items: ["e1"] },
      unconsumed: { total: 2, bySource: { lockfile: 1, document: 1 }, items: ["e2", "e3"] },
    };
    const problems = validateCoverageStats(doubled, MANIFEST_IDS);

    assert.ok(problems.some((problem) => problem.includes("e1") && problem.includes("also evaluated")));
  });

  it("rejects an unconsumed bucket that is not the manifest remainder", () => {
    const invented = {
      ...BASE_COVERAGE,
      evaluated: { total: 1, bySource: { lockfile: 1 }, items: ["e1"] },
      unconsumed: { total: 0 },
    };
    const problems = validateCoverageStats(invented, MANIFEST_IDS);

    assert.ok(problems.some((problem) => problem.includes("coverageStats.unconsumed")));
  });

  it("rejects an unexplained declared-unlinked gap and inconsistent source counts", () => {
    const bad = {
      evaluated: { total: 2, bySource: { lockfile: 1 } },
      declaredUnlinked: { total: 1 },
      skipped: { total: 0 },
      unconsumed: { total: 0 },
    };
    const problems = validateCoverageStats(bad);

    assert.ok(problems.some((problem) => problem.includes("sums to 1")));
    assert.ok(problems.some((problem) => problem.includes("declaredUnlinked")));
  });

  it("accepts a fully covered run", () => {
    const { stats, problems } = composeCoverageStats({
      items: EVIDENCE,
      evaluatedRefs: ["e1", "e2", "e3"],
      declaredUnlinked: { total: 0 },
      skippedBuckets: [],
    });

    assert.deepEqual(problems, []);
    assert.deepEqual(validateCoverageStats(stats), []);
  });
});

describe("judgment consistency (ADR-020 D2)", () => {
  const criteria: EvaluationCriterionRef[] = [
    { criterionKey: "architecture", kind: "SCORED", name: "Architecture" },
    { criterionKey: "missing-tests", kind: "ASSERTION", name: "Missing tests" },
  ];

  const verdict = (criterionKey: string): EvaluationVerdict => ({
    criterionKey,
    score: 3,
    confidence: "medium",
    coverage: { included: 2, skipped: 0 },
    evidenceRefs: ["e1"],
    rationale: "matches the anchors",
  });

  it("accepts verdicts on scored criteria and findings on assertion criteria", () => {
    const problems = validateJudgment({
      criteria,
      verdicts: [verdict("architecture")],
      findings: [
        {
          criterionKey: "missing-tests",
          fingerprint: "module:map",
          severity: "MEDIUM",
          title: "Module map has no tests",
        },
      ],
    });

    assert.deepEqual(problems, []);
  });

  it("refuses to put a scored conclusion into the finding lifecycle", () => {
    const problems = validateJudgment({
      criteria,
      verdicts: [],
      findings: [{ criterionKey: "architecture", fingerprint: "arch", severity: "LOW", title: "Architecture" }],
    });

    assert.ok(problems.some((problem) => problem.includes("targets SCORED criterion")));
  });

  it("refuses a verdict on an assertion criterion and unknown criterion keys", () => {
    const problems = validateJudgment({
      criteria,
      verdicts: [verdict("missing-tests"), verdict("does-not-exist")],
      findings: [],
    });

    assert.ok(problems.some((problem) => problem.includes("targets ASSERTION criterion")));
    assert.ok(problems.some((problem) => problem.includes("not a criterion of the version")));
  });

  it("rejects duplicate verdicts and duplicate finding fingerprints", () => {
    const problems = validateJudgment({
      criteria,
      verdicts: [verdict("architecture"), verdict("architecture")],
      findings: [
        { criterionKey: "missing-tests", fingerprint: "same", severity: "HIGH", title: "a" },
        { criterionKey: "missing-tests", fingerprint: "same", severity: "HIGH", title: "b" },
      ],
    });

    assert.ok(problems.some((problem) => problem.includes("appears more than once")));
    assert.ok(problems.some((problem) => problem.includes("missing-tests/same")));
  });

  it("rejects evidence refs that name no manifest item, on verdicts and findings alike", () => {
    const evidenceIds = new Set(["e1", "e2"]);
    const verdictProblems = validateJudgment({
      criteria,
      verdicts: [{ ...verdict("architecture"), evidenceRefs: ["e1", "ghost"] }],
      findings: [],
      evidenceIds,
    });
    const findingProblems = validateJudgment({
      criteria,
      verdicts: [],
      findings: [
        {
          criterionKey: "missing-tests",
          fingerprint: "module:map",
          severity: "MEDIUM",
          title: "Module map has no tests",
          evidenceRefs: ["ghost"],
        },
      ],
      evidenceIds,
    });

    assert.ok(verdictProblems.some((problem) => problem.includes("references unknown evidence ghost")));
    assert.ok(findingProblems.some((problem) => problem.includes("references unknown evidence ghost")));
  });

  it("accepts evidence refs that resolve inside the manifest", () => {
    const problems = validateJudgment({
      criteria,
      verdicts: [{ ...verdict("architecture"), evidenceRefs: ["e1", "e2"] }],
      findings: [],
      evidenceIds: new Set(["e1", "e2"]),
    });

    assert.deepEqual(problems, []);
  });

  it("rejects a verdict with an unknown confidence", () => {
    const bad = { ...verdict("architecture"), confidence: "certain" } as unknown as EvaluationVerdict;
    const problems = validateJudgment({ criteria, verdicts: [bad], findings: [] });
    assert.ok(problems.some((problem) => problem.includes("unknown confidence")));
  });

  it("rejects a verdict with malformed coverage counts", () => {
    const fractional = { ...verdict("architecture"), coverage: { included: 1.5, skipped: 0 } };
    const negative = { ...verdict("architecture"), coverage: { included: 1, skipped: -1 } };
    for (const bad of [fractional, negative]) {
      const problems = validateJudgment({ criteria, verdicts: [bad], findings: [] });
      assert.ok(problems.some((problem) => problem.includes("coverage must hold")));
    }
  });

  it("rejects a finding with an unknown severity", () => {
    const bad: EvaluationFindingCandidate = {
      criterionKey: "missing-tests",
      fingerprint: "module:map",
      severity: "TRIVIAL" as EvaluationFindingCandidate["severity"],
      title: "Module map has no tests",
    };
    const problems = validateJudgment({ criteria, verdicts: [], findings: [bad] });
    assert.ok(problems.some((problem) => problem.includes("unknown severity")));
  });
});
