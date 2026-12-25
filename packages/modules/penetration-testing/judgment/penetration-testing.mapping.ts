import { createHash } from "node:crypto";
import type { EvaluationFindingSeverity } from "@modules/evaluation/ports/evaluation.contracts";

import {
  PENETRATION_TESTING_CRITERION_BROKEN_ACCESS_CONTROL,
  PENETRATION_TESTING_CRITERION_CERTIFICATE_ISSUE,
  PENETRATION_TESTING_CRITERION_CONFIRMED_EXPLOIT,
  PENETRATION_TESTING_CRITERION_EXPOSED_SENSITIVE_FILE,
  PENETRATION_TESTING_CRITERION_EXPOSED_SERVICE,
  PENETRATION_TESTING_CRITERION_INJECTION,
  PENETRATION_TESTING_CRITERION_SECURITY_MISCONFIGURATION,
  PENETRATION_TESTING_CRITERION_TECHNOLOGY_DISCLOSURE,
  PENETRATION_TESTING_CRITERION_TLS_WEAKNESS,
  PENETRATION_TESTING_CRITERION_UNCLASSIFIED,
  PENETRATION_TESTING_CRITERION_UNRESTRICTED_UPLOAD,
  PENETRATION_TESTING_CRITERION_VULNERABLE_COMPONENT,
} from "../penetration-testing.constants";
import type { PenetrationTestingEngineFinding } from "../ports/penetration-testing.contracts";

/**
 * Deterministic engine → criterion mapping (ADR-075 §6). Data, not code paths:
 * an engine rule either matches a named criterion or falls into `unclassified`;
 * nothing is dropped (ADR-020 D5.2).
 */
const RULE_TABLE: readonly { engine?: string; pattern: RegExp; criterion: string }[] = [
  {
    // L3 verifies one finding and produces one proof: the finding names the
    // criterion it proves. Listed first and without an engine, because the
    // proof may come from any verification engine, and a rule set that does not
    // allow `confirmed-exploit` falls through to its own mapping.
    pattern: /(confirmed[\s-]?exploit|exploit[\s-]?confirmed)/i,
    criterion: PENETRATION_TESTING_CRITERION_CONFIRMED_EXPLOIT,
  },
  { engine: "connect-probe", pattern: /.*/, criterion: PENETRATION_TESTING_CRITERION_EXPOSED_SERVICE },
  {
    // ADR-095: certificate facts from sslyze are their own criterion; the
    // catch-all below stays for protocol, cipher and implementation flaws.
    // The pattern is unanchored because it tests the joined ruleId/ruleName/
    // title/tags haystack, not the ruleId alone.
    engine: "sslyze",
    pattern: /certificate-(expired|self-signed|hostname-mismatch|weak-key)/i,
    criterion: PENETRATION_TESTING_CRITERION_CERTIFICATE_ISSUE,
  },
  { engine: "sslyze", pattern: /.*/, criterion: PENETRATION_TESTING_CRITERION_TLS_WEAKNESS },
  {
    engine: "httpx",
    pattern: /(tls|certificate|cert|ssl)/i,
    criterion: PENETRATION_TESTING_CRITERION_CERTIFICATE_ISSUE,
  },
  {
    engine: "httpx",
    pattern: /(tech|server|powered-by|x-generator)/i,
    criterion: PENETRATION_TESTING_CRITERION_TECHNOLOGY_DISCLOSURE,
  },
  { engine: "httpx", pattern: /.*/, criterion: PENETRATION_TESTING_CRITERION_EXPOSED_SERVICE },
  {
    // XSS is an injection too (nightwatch-backend ADR-101 D5): ZAP's active
    // reflected-XSS alerts read "Cross Site Scripting (Reflected)", which the
    // SQL/command-only roots could not match and fell through to unclassified.
    pattern:
      /(sql[\s-]?injection|sqli|sqlmap|command[\s-]?injection|ssti|template[\s-]?injection|cross[\s-]?site[\s-]?scripting|xss)/i,
    criterion: PENETRATION_TESTING_CRITERION_INJECTION,
  },
  {
    pattern: /(unrestricted[\s-]?upload|arbitrary[\s-]?file|file[\s-]?upload|upload[\s-]?endpoint)/i,
    criterion: PENETRATION_TESTING_CRITERION_UNRESTRICTED_UPLOAD,
  },
  {
    pattern: /(access[\s-]?control|auth[\s-]?bypass|idor|broken[\s-]?auth|privilege[\s-]?escalation)/i,
    criterion: PENETRATION_TESTING_CRITERION_BROKEN_ACCESS_CONTROL,
  },
  {
    pattern: /(sensitive|exposure|backup|\.git|\.env|debug|actuator|swagger)/i,
    criterion: PENETRATION_TESTING_CRITERION_EXPOSED_SENSITIVE_FILE,
  },
  {
    pattern: /(cve-\d{4}-\d+|outdated|vulnerable[\s-]?component|component[\s-]?version)/i,
    criterion: PENETRATION_TESTING_CRITERION_VULNERABLE_COMPONENT,
  },
  {
    pattern: /(misconfig|cors|cookie|header|security[\s-]?policy|clickjack)/i,
    criterion: PENETRATION_TESTING_CRITERION_SECURITY_MISCONFIGURATION,
  },
];

export function mapEngineFindingCriterion(
  finding: PenetrationTestingEngineFinding,
  allowedCriteria: ReadonlySet<string>,
): string | null {
  const haystack = [finding.ruleId, finding.ruleName ?? "", finding.title, ...(finding.tags ?? [])].join(" ");
  const engine = finding.engine.toLowerCase();
  for (const rule of RULE_TABLE) {
    if (rule.engine && rule.engine !== engine) continue;
    if (!rule.pattern.test(haystack)) continue;
    if (allowedCriteria.has(rule.criterion)) return rule.criterion;
  }
  if (allowedCriteria.has(PENETRATION_TESTING_CRITERION_UNCLASSIFIED)) {
    return PENETRATION_TESTING_CRITERION_UNCLASSIFIED;
  }
  // A rule set without the catch-all cannot express this finding. Falling back to
  // "the first allowed criterion" would report an unknown rule as whatever
  // happens to come first — for L3 that is `confirmed-exploit` (ADR-087) — so the
  // judgment refuses instead of inventing a criterion.
  return null;
}

export function normalizeSeverity(raw: string, cvssScore?: number): EvaluationFindingSeverity {
  if (typeof cvssScore === "number" && Number.isFinite(cvssScore)) {
    if (cvssScore >= 9) return "CRITICAL";
    if (cvssScore >= 7) return "HIGH";
    if (cvssScore >= 4) return "MEDIUM";
    if (cvssScore > 0) return "LOW";
    return "INFO";
  }
  const value = raw.trim().toLowerCase();
  if (value === "critical" || value === "4") return "CRITICAL";
  if (value === "high" || value === "3") return "HIGH";
  if (value === "medium" || value === "moderate" || value === "2") return "MEDIUM";
  if (value === "low" || value === "1") return "LOW";
  return "INFO";
}

const SEVERITY_ORDER: readonly EvaluationFindingSeverity[] = ["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"];

/** E2 policy: a confirmed exploit may raise a suspected finding by one level, never by two. */
export function upliftSeverity(severity: EvaluationFindingSeverity, levels = 1): EvaluationFindingSeverity {
  const index = SEVERITY_ORDER.indexOf(severity);
  return SEVERITY_ORDER[Math.min(SEVERITY_ORDER.length - 1, index + levels)];
}

export function isConfirmedExploitCriterion(criterionKey: string): boolean {
  return criterionKey === PENETRATION_TESTING_CRITERION_CONFIRMED_EXPLOIT;
}

/**
 * Stable finding identity: subject is implicit in the table key, so the
 * fingerprint covers criterion, engine rule and location (ADR-075 §6).
 */
export function penetrationTestingFingerprint(parts: {
  criterionKey: string;
  engine: string;
  ruleId: string;
  location: string;
}): string {
  return createHash("sha256")
    .update([parts.criterionKey, parts.engine, parts.ruleId, parts.location].join("\u0000"))
    .digest("hex");
}
