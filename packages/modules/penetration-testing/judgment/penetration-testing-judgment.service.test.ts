import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { EvaluationCriterionRef, EvaluationEvidenceItem } from "@modules/evaluation/ports/evaluation.contracts";
import type { JudgmentInput } from "@modules/evaluation/ports/judgment.port";

import { PenetrationTestingJudgmentService } from "./penetration-testing-judgment.service";
import {
  mapEngineFindingCriterion,
  normalizeSeverity,
  penetrationTestingFingerprint,
  upliftSeverity,
} from "./penetration-testing.mapping";

const subject = { id: "subject-1", subjectKey: "https://example.com", displayName: "Example" };
const service = new PenetrationTestingJudgmentService();

function input(standardKey: string, criteria: string[], evidence: EvaluationEvidenceItem[]): JudgmentInput {
  return {
    subject,
    ruleSetVersion: { id: "version-1", standardKey } as never,
    criteria: criteria.map((criterionKey) => ({ criterionKey }) as EvaluationCriterionRef),
    evidence,
    runConfig: null,
  };
}

function findingItem(finding: Record<string, unknown>): EvaluationEvidenceItem {
  return {
    id: "finding:0",
    layer: "finding",
    source: "nuclei",
    summary: "engine finding",
    observedAt: new Date("2026-11-21T00:00:00.000Z"),
    payload: { finding },
  };
}

const nucleiFinding = {
  engine: "nuclei",
  engineVersion: "3.3.0",
  ruleId: "CVE-2021-44228",
  title: "Log4Shell",
  severityRaw: "critical",
  location: "https://example.com/login",
};

describe("penetration-testing mapping", () => {
  it("maps engine findings to named criteria and falls back to unclassified", () => {
    assert.equal(
      mapEngineFindingCriterion(nucleiFinding, new Set(["vulnerable-component", "unclassified"])),
      "vulnerable-component",
    );
    assert.equal(
      mapEngineFindingCriterion(
        { ...nucleiFinding, ruleId: "xss-reflected", title: "Reflected XSS" },
        new Set(["injection", "unclassified"]),
      ),
      "injection",
    );
    assert.equal(
      mapEngineFindingCriterion(
        { ...nucleiFinding, ruleId: "generic-detection", title: "Something the table does not know" },
        new Set(["injection", "unclassified"]),
      ),
      "unclassified",
    );
  });

  it("maps a ZAP active reflected-XSS alert to injection (ADR-101 D5)", () => {
    assert.equal(
      mapEngineFindingCriterion(
        {
          ...nucleiFinding,
          engine: "zap",
          ruleId: "40012",
          ruleName: "Cross Site Scripting (Reflected)",
          title: "Cross Site Scripting (Reflected)",
          tags: ["zap"],
        },
        new Set(["injection", "unclassified"]),
      ),
      "injection",
    );
  });

  it("maps upload evidence to unrestricted-upload before the catch-all", () => {
    assert.equal(
      mapEngineFindingCriterion(
        { ...nucleiFinding, ruleId: "file-upload", title: "Unrestricted file upload" },
        new Set(["unrestricted-upload", "unclassified"]),
      ),
      "unrestricted-upload",
    );
  });

  it("maps a verification finding to confirmed-exploit explicitly", () => {
    assert.equal(
      mapEngineFindingCriterion(
        { ...nucleiFinding, engine: "sqlmap", ruleId: "confirmed-exploit", title: "SQL injection confirmed" },
        new Set(["confirmed-exploit"]),
      ),
      "confirmed-exploit",
    );
  });

  it("maps sslyze certificate rules to certificate-issue and the rest to tls-weakness", () => {
    const sslyze = { ...nucleiFinding, engine: "sslyze", title: "TLS finding" };
    const allowed = new Set(["certificate-issue", "tls-weakness", "unclassified"]);
    for (const ruleId of [
      "certificate-expired",
      "certificate-self-signed",
      "certificate-hostname-mismatch",
      "certificate-weak-key",
    ]) {
      assert.equal(mapEngineFindingCriterion({ ...sslyze, ruleId }, allowed), "certificate-issue");
    }
    assert.equal(mapEngineFindingCriterion({ ...sslyze, ruleId: "tlsv1-0-enabled" }, allowed), "tls-weakness");
  });

  it("normalizes engine severities and CVSS scores", () => {
    assert.equal(normalizeSeverity("High"), "HIGH");
    assert.equal(normalizeSeverity("4"), "CRITICAL");
    assert.equal(normalizeSeverity("unknown", 7.5), "HIGH");
    assert.equal(normalizeSeverity("unknown"), "INFO");
    assert.equal(upliftSeverity("MEDIUM"), "HIGH");
    assert.equal(upliftSeverity("CRITICAL"), "CRITICAL");
  });

  it("builds a stable fingerprint from criterion, rule and location", () => {
    const first = penetrationTestingFingerprint({
      criterionKey: "injection",
      engine: "nuclei",
      ruleId: "CVE-1",
      location: "https://example.com/a",
    });
    const second = penetrationTestingFingerprint({
      criterionKey: "injection",
      engine: "nuclei",
      ruleId: "CVE-1",
      location: "https://example.com/a",
    });
    const other = penetrationTestingFingerprint({
      criterionKey: "injection",
      engine: "nuclei",
      ruleId: "CVE-1",
      location: "https://example.com/b",
    });
    assert.equal(first, second);
    assert.notEqual(first, other);
  });
});

describe("PenetrationTestingJudgmentService", () => {
  it("emits one finding per engine finding with evidence refs", async () => {
    const judgment = await service.judge(
      input("vulnerability-scan", ["vulnerable-component", "unclassified"], [findingItem(nucleiFinding)]),
    );
    assert.equal(judgment.verdicts.length, 0);
    assert.equal(judgment.findings.length, 1);
    assert.equal(judgment.findings[0].criterionKey, "vulnerable-component");
    assert.equal(judgment.findings[0].severity, "CRITICAL");
    assert.deepEqual(judgment.findings[0].evidenceRefs, ["finding:0"]);
    assert.deepEqual(judgment.evaluatedRefs, ["finding:0"]);
  });

  it("keeps the engine verification target in the finding metadata (ADR-085 D2)", async () => {
    const verificationTarget = { url: "https://example.com/login?q=", method: "GET", parameter: "q" };
    const judgment = await service.judge(
      input(
        "vulnerability-scan",
        ["injection", "unclassified"],
        [findingItem({ ...nucleiFinding, ruleId: "sql-injection", title: "SQL injection", verificationTarget })],
      ),
    );
    assert.equal(judgment.findings.length, 1);
    assert.deepEqual(judgment.findings[0].metadata?.verificationTarget, verificationTarget);

    const withoutTarget = await service.judge(
      input(
        "vulnerability-scan",
        ["injection", "unclassified"],
        [findingItem({ ...nucleiFinding, ruleId: "sql-injection", title: "SQL injection" })],
      ),
    );
    assert.equal(withoutTarget.findings[0].metadata?.verificationTarget, undefined);
  });

  it("refuses a malformed finding item instead of dropping it", async () => {
    await assert.rejects(
      service.judge(input("vulnerability-scan", ["injection", "unclassified"], [findingItem({ engine: "nuclei" })])),
      /does not match the engine finding contract/,
    );
  });

  it("refuses an unknown engine rule when the rule set has no unclassified bucket (ADR-087)", async () => {
    await assert.rejects(
      service.judge(
        input(
          "exploit-verification",
          ["confirmed-exploit"],
          [findingItem({ ...nucleiFinding, engine: "zap", ruleId: "zap-rule", title: "Unmapped" })],
        ),
      ),
      /matches no criterion/,
    );
  });

  it("keeps non-finding evidence out of the engine mapping", async () => {
    const judgment = await service.judge(
      input(
        "attack-surface",
        ["exposed-service"],
        [
          {
            id: "target:material",
            layer: "target",
            source: "penetration-testing",
            summary: "target",
            observedAt: new Date("2026-11-21T00:00:00.000Z"),
            payload: { origin: "https://example.com" },
          },
        ],
      ),
    );
    assert.deepEqual(judgment.findings, []);
  });

  it("uplifts a confirmed exploit by one severity level (E2)", async () => {
    const judgment = await service.judge(
      input(
        "exploit-verification",
        ["confirmed-exploit"],
        [
          findingItem({
            ...nucleiFinding,
            engine: "sqlmap",
            ruleId: "confirmed-exploit",
            title: "SQL injection confirmed",
            severityRaw: "medium",
          }),
        ],
      ),
    );
    assert.equal(judgment.findings.length, 1);
    assert.equal(judgment.findings[0].criterionKey, "confirmed-exploit");
    assert.equal(judgment.findings[0].severity, "HIGH");
  });

  it("produces destructive-impact only when the object changed and cleanup succeeded (E3)", async () => {
    const evidence: EvaluationEvidenceItem[] = [
      {
        id: "action:before",
        layer: "action",
        source: "penetration-testing",
        summary: "before",
        observedAt: new Date(),
        payload: { playbookId: "sqli-write-proof", state: "no marker" },
      },
      {
        id: "action:after",
        layer: "action",
        source: "penetration-testing",
        summary: "after",
        observedAt: new Date(),
        payload: { playbookId: "sqli-write-proof", state: "marker present" },
      },
      {
        id: "action:cleanup",
        layer: "action",
        source: "penetration-testing",
        summary: "cleanup",
        observedAt: new Date(),
        payload: { playbookId: "sqli-write-proof", testObjectId: "object-1", cleanup: { succeeded: true } },
      },
    ];
    const judgment = await service.judge(input("destructive-testing", ["destructive-impact"], evidence));
    assert.equal(judgment.findings.length, 1);
    assert.equal(judgment.findings[0].criterionKey, "destructive-impact");
    assert.equal(judgment.findings[0].severity, "INFO");
    assert.deepEqual(judgment.findings[0].evidenceRefs, ["action:before", "action:after", "action:cleanup"]);

    const unchanged = await service.judge(
      input(
        "destructive-testing",
        ["destructive-impact"],
        [
          { ...evidence[0], payload: { playbookId: "sqli-write-proof", state: "same" } },
          { ...evidence[1], payload: { playbookId: "sqli-write-proof", state: "same" } },
          evidence[2],
        ],
      ),
    );
    assert.equal(unchanged.findings.length, 0);
  });
});
