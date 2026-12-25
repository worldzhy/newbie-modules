/** Feature key this module registers subjects under (ADR-069). */
export const PENETRATION_TESTING_SUBJECT_TYPE = "penetration-testing";

/**
 * Subject kind owned by this feature (ADR-075 §1). It must not reuse
 * `web-origin`: the three skeleton ports are keyed by kind through global DI
 * tokens, and `SecurityEvaluationModule` already owns that kind.
 */
export const PENETRATION_TESTING_SUBJECT_KIND_WEB_TARGET = "web-target";

export const PENETRATION_TESTING_SUBJECT_KINDS = [PENETRATION_TESTING_SUBJECT_KIND_WEB_TARGET] as const;

export type PenetrationTestingSubjectKind = (typeof PENETRATION_TESTING_SUBJECT_KINDS)[number];

/** The four test intensities (ADR-075 §2). One subject, four keys. */
export const PENETRATION_TESTING_LEVELS = ["L1", "L2", "L3", "L4"] as const;

export type PenetrationTestingLevel = (typeof PENETRATION_TESTING_LEVELS)[number];

export const PENETRATION_TESTING_KEY_ATTACK_SURFACE = "attack-surface";
export const PENETRATION_TESTING_KEY_VULNERABILITY_SCAN = "vulnerability-scan";
export const PENETRATION_TESTING_KEY_EXPLOIT_VERIFICATION = "exploit-verification";
export const PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING = "destructive-testing";

export const PENETRATION_TESTING_KEYS = [
  PENETRATION_TESTING_KEY_ATTACK_SURFACE,
  PENETRATION_TESTING_KEY_VULNERABILITY_SCAN,
  PENETRATION_TESTING_KEY_EXPLOIT_VERIFICATION,
  PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING,
] as const;

export type PenetrationTestingKey = (typeof PENETRATION_TESTING_KEYS)[number];

/** Level ↔ key mappings shared by run admission and criteria selection. */
export const PENETRATION_TESTING_LEVEL_BY_KEY: Readonly<Record<PenetrationTestingKey, PenetrationTestingLevel>> = {
  [PENETRATION_TESTING_KEY_ATTACK_SURFACE]: "L1",
  [PENETRATION_TESTING_KEY_VULNERABILITY_SCAN]: "L2",
  [PENETRATION_TESTING_KEY_EXPLOIT_VERIFICATION]: "L3",
  [PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING]: "L4",
};

export const PENETRATION_TESTING_KEY_BY_LEVEL: Readonly<Record<PenetrationTestingLevel, PenetrationTestingKey>> = {
  L1: PENETRATION_TESTING_KEY_ATTACK_SURFACE,
  L2: PENETRATION_TESTING_KEY_VULNERABILITY_SCAN,
  L3: PENETRATION_TESTING_KEY_EXPLOIT_VERIFICATION,
  L4: PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING,
};

export function isPenetrationTestingKey(value: unknown): value is PenetrationTestingKey {
  return typeof value === "string" && (PENETRATION_TESTING_KEYS as readonly string[]).includes(value);
}

/**
 * The criteria version this build ships for each key (ADR-037, ADR-088). A
 * version identifies one standardKey's content, so a content change bumps that
 * key alone: the `unrestricted-upload` criterion moved only `vulnerability-scan`
 * to v2, while the other three keys still ship the content they published as v1.
 */
export const PENETRATION_TESTING_RULE_SET_VERSIONS: Readonly<Record<PenetrationTestingKey, string>> = {
  [PENETRATION_TESTING_KEY_ATTACK_SURFACE]: "v1",
  [PENETRATION_TESTING_KEY_VULNERABILITY_SCAN]: "v2",
  [PENETRATION_TESTING_KEY_EXPLOIT_VERIFICATION]: "v1",
  [PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING]: "v1",
};

/**
 * ASSERTION criteria (ADR-075 §6). Every criterion is an assertion: one fact,
 * one finding. Coverage is expressed by the skeleton's coverage stats, never by
 * a numeric score.
 */
export const PENETRATION_TESTING_CRITERION_EXPOSED_SERVICE = "exposed-service";
export const PENETRATION_TESTING_CRITERION_CERTIFICATE_ISSUE = "certificate-issue";
export const PENETRATION_TESTING_CRITERION_TECHNOLOGY_DISCLOSURE = "technology-disclosure";
export const PENETRATION_TESTING_CRITERION_TLS_WEAKNESS = "tls-weakness";
export const PENETRATION_TESTING_CRITERION_SECURITY_MISCONFIGURATION = "security-misconfiguration";
export const PENETRATION_TESTING_CRITERION_VULNERABLE_COMPONENT = "vulnerable-component";
export const PENETRATION_TESTING_CRITERION_INJECTION = "injection";
export const PENETRATION_TESTING_CRITERION_BROKEN_ACCESS_CONTROL = "broken-access-control";
export const PENETRATION_TESTING_CRITERION_EXPOSED_SENSITIVE_FILE = "exposed-sensitive-file";
export const PENETRATION_TESTING_CRITERION_UNRESTRICTED_UPLOAD = "unrestricted-upload";
export const PENETRATION_TESTING_CRITERION_CONFIRMED_EXPLOIT = "confirmed-exploit";
export const PENETRATION_TESTING_CRITERION_DESTRUCTIVE_IMPACT = "destructive-impact";
export const PENETRATION_TESTING_CRITERION_UNCLASSIFIED = "unclassified";

export const PENETRATION_TESTING_CRITERION_KEYS = [
  PENETRATION_TESTING_CRITERION_EXPOSED_SERVICE,
  PENETRATION_TESTING_CRITERION_CERTIFICATE_ISSUE,
  PENETRATION_TESTING_CRITERION_TECHNOLOGY_DISCLOSURE,
  PENETRATION_TESTING_CRITERION_TLS_WEAKNESS,
  PENETRATION_TESTING_CRITERION_SECURITY_MISCONFIGURATION,
  PENETRATION_TESTING_CRITERION_VULNERABLE_COMPONENT,
  PENETRATION_TESTING_CRITERION_INJECTION,
  PENETRATION_TESTING_CRITERION_BROKEN_ACCESS_CONTROL,
  PENETRATION_TESTING_CRITERION_EXPOSED_SENSITIVE_FILE,
  PENETRATION_TESTING_CRITERION_UNRESTRICTED_UPLOAD,
  PENETRATION_TESTING_CRITERION_CONFIRMED_EXPLOIT,
  PENETRATION_TESTING_CRITERION_DESTRUCTIVE_IMPACT,
  PENETRATION_TESTING_CRITERION_UNCLASSIFIED,
] as const;

export type PenetrationTestingCriterionKey = (typeof PENETRATION_TESTING_CRITERION_KEYS)[number];

/**
 * Which criterion each key can emit. A key version only accepts findings for
 * its own criteria; the judgment filters against this set so an engine rule
 * cannot smuggle a criterion into the wrong rule set.
 */
export const PENETRATION_TESTING_CRITERIA_BY_KEY: Readonly<Record<PenetrationTestingKey, readonly string[]>> = {
  [PENETRATION_TESTING_KEY_ATTACK_SURFACE]: [
    PENETRATION_TESTING_CRITERION_EXPOSED_SERVICE,
    PENETRATION_TESTING_CRITERION_CERTIFICATE_ISSUE,
    PENETRATION_TESTING_CRITERION_TECHNOLOGY_DISCLOSURE,
    PENETRATION_TESTING_CRITERION_TLS_WEAKNESS,
  ],
  [PENETRATION_TESTING_KEY_VULNERABILITY_SCAN]: [
    PENETRATION_TESTING_CRITERION_SECURITY_MISCONFIGURATION,
    PENETRATION_TESTING_CRITERION_VULNERABLE_COMPONENT,
    PENETRATION_TESTING_CRITERION_INJECTION,
    PENETRATION_TESTING_CRITERION_BROKEN_ACCESS_CONTROL,
    PENETRATION_TESTING_CRITERION_EXPOSED_SENSITIVE_FILE,
    PENETRATION_TESTING_CRITERION_UNRESTRICTED_UPLOAD,
    PENETRATION_TESTING_CRITERION_UNCLASSIFIED,
  ],
  [PENETRATION_TESTING_KEY_EXPLOIT_VERIFICATION]: [PENETRATION_TESTING_CRITERION_CONFIRMED_EXPLOIT],
  [PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING]: [PENETRATION_TESTING_CRITERION_DESTRUCTIVE_IMPACT],
};

/** Target environment; L4 is non-production only (ADR-075 §2, §4). */
export const PENETRATION_TESTING_ENVIRONMENTS = ["PRODUCTION", "NON_PRODUCTION"] as const;

export type PenetrationTestingEnvironment = (typeof PENETRATION_TESTING_ENVIRONMENTS)[number];

export const PENETRATION_TESTING_TEST_OBJECT_KINDS = ["RECORD", "ACCOUNT", "FILE", "PATH"] as const;

export type PenetrationTestingTestObjectKind = (typeof PENETRATION_TESTING_TEST_OBJECT_KINDS)[number];

/**
 * Fixed L4 playbook catalogue (ADR-075 §2, B′). Playbooks are code, not data:
 * a new destructive proof ships as a reviewed module version, never as a
 * database row an operator can edit.
 */
export interface PenetrationTestingPlaybook {
  id: string;
  version: string;
  attackClass: string;
  testObjectKind: PenetrationTestingTestObjectKind;
  description: string;
}

export const PENETRATION_TESTING_PLAYBOOKS: readonly PenetrationTestingPlaybook[] = [
  {
    id: "sqli-write-proof",
    version: "v1",
    attackClass: "sql-injection",
    testObjectKind: "RECORD",
    description:
      "Prove write access through a SQL injection by inserting a marker row in the declared disposable record scope, reading it back, then deleting it.",
  },
  {
    id: "upload-proof",
    version: "v1",
    attackClass: "unrestricted-file-upload",
    testObjectKind: "FILE",
    description:
      "Prove code or content execution through an upload endpoint by writing a marker file to the declared disposable path, reading it back, then deleting it.",
  },
  {
    id: "stored-xss-proof",
    version: "v1",
    attackClass: "stored-xss",
    testObjectKind: "RECORD",
    description:
      "Prove stored script execution by writing a marker payload to the declared disposable record, confirming it is served unescaped, then deleting the record.",
  },
  {
    id: "cmd-injection-proof",
    version: "v1",
    attackClass: "command-injection",
    testObjectKind: "PATH",
    description:
      "Prove command execution by running a benign marker command in the declared disposable path, reading its output, then removing the marker.",
  },
] as const;

export function findPlaybook(id: unknown): PenetrationTestingPlaybook | null {
  if (typeof id !== "string") return null;
  return PENETRATION_TESTING_PLAYBOOKS.find((playbook) => playbook.id === id) ?? null;
}

/**
 * Which attack classes each L2 criterion may be verified as (ADR-085 D3). The
 * table is a module constant published with the criteria version: a new
 * playbook class or a new criterion ships in the same module release, and a
 * host can never extend it. Criteria absent here are not verifiable at all.
 */
export const PENETRATION_TESTING_L3_ATTACK_CLASSES: Readonly<Record<string, readonly string[]>> = {
  [PENETRATION_TESTING_CRITERION_INJECTION]: ["sql-injection", "stored-xss", "command-injection"],
  [PENETRATION_TESTING_CRITERION_UNRESTRICTED_UPLOAD]: ["unrestricted-file-upload"],
};

/** The attack classes one criterion can be verified as; empty means not verifiable. */
export function l3AttackClassesForCriterion(criterionKey: string): readonly string[] {
  return PENETRATION_TESTING_L3_ATTACK_CLASSES[criterionKey] ?? [];
}

/**
 * Every attack class the module can ever ask L3 to verify (ADR-086). The host
 * validates the runner's declaration against this catalogue, so the deployment
 * can narrow the set but never extend the vocabulary.
 */
export const PENETRATION_TESTING_L3_ATTACK_CLASS_CATALOGUE: readonly string[] = [
  ...new Set(Object.values(PENETRATION_TESTING_L3_ATTACK_CLASSES).flat()),
];

/** Per-level execution budget (ADR-075 §5). Policy values, not deployment env. */
export interface PenetrationTestingBudget {
  maxRequests: number;
  timeoutMs: number;
  maxConcurrency: number;
  maxRequestsPerSecond: number;
}

export const PENETRATION_TESTING_BUDGET_BY_KEY: Readonly<Record<PenetrationTestingKey, PenetrationTestingBudget>> = {
  [PENETRATION_TESTING_KEY_ATTACK_SURFACE]: {
    maxRequests: 2_000,
    timeoutMs: 300_000,
    maxConcurrency: 1,
    maxRequestsPerSecond: 20,
  },
  [PENETRATION_TESTING_KEY_VULNERABILITY_SCAN]: {
    // One pass of the baked nuclei corpus costs about 25k requests and roughly
    // 700 s of wall clock (measured on real L2 runs, 2026-12-22), so a 5k cap
    // could never finish and every scan ended as FAILED with the engines
    // starved. The ceiling has to hold the corpus plus the whitelisted ZAP
    // active scan (nightwatch-backend ADR-101): 54k requests / 30 minutes keeps
    // the same 30 req/s envelope, while the runner reserves the wall clock ZAP
    // and sslyze need (`timeoutMs` is the rate envelope's denominator —
    // `min(maxRequestsPerSecond, maxRequests * 1000 / timeoutMs)` — so growing
    // it alone would slow the scan down).
    maxRequests: 54_000,
    timeoutMs: 1_800_000,
    maxConcurrency: 2,
    maxRequestsPerSecond: 60,
  },
  [PENETRATION_TESTING_KEY_EXPLOIT_VERIFICATION]: {
    maxRequests: 500,
    timeoutMs: 300_000,
    maxConcurrency: 1,
    maxRequestsPerSecond: 5,
  },
  [PENETRATION_TESTING_KEY_DESTRUCTIVE_TESTING]: {
    maxRequests: 50,
    timeoutMs: 300_000,
    maxConcurrency: 1,
    maxRequestsPerSecond: 1,
  },
};

/** Ownership verification policy, identical in every deployment (ADR-044 §2, ADR-053). */
export const PENETRATION_TESTING_VERIFICATION_INTERVAL_DAYS = 30;
export const PENETRATION_TESTING_REVERIFY_FAILURE_THRESHOLD = 3;
export const PENETRATION_TESTING_TOKEN_BYTES = 32;

export const PENETRATION_TESTING_DNS_TXT_NAME_PREFIX = "_nightwatch-verify";
export const PENETRATION_TESTING_DNS_TXT_VALUE_PREFIX = "nightwatch-verify=";
export const PENETRATION_TESTING_WELL_KNOWN_PATH = "/.well-known/nightwatch-verification.txt";

export const PENETRATION_TESTING_VERIFICATION_METHODS = ["DNS_TXT", "WELL_KNOWN"] as const;

export type PenetrationTestingVerificationMethod = (typeof PENETRATION_TESTING_VERIFICATION_METHODS)[number];

/** Path roles a scan may target; the asset owns role → relative path. */
export const PENETRATION_TESTING_PATH_ROLES = ["entry", "api.session"] as const;

export type PenetrationTestingPathRole = (typeof PENETRATION_TESTING_PATH_ROLES)[number];

/** Evidence retention of raw engine artefacts (ADR-075 §7). */
export const PENETRATION_TESTING_RAW_EVIDENCE_RETENTION_DAYS = 180;

/** Execution outcomes of the feature's own audit row (ADR-075 §3). */
export const PENETRATION_TESTING_EXECUTION_OUTCOMES = ["SUCCEEDED", "FAILED", "KILLED", "CLEANUP_FAILED"] as const;

export type PenetrationTestingExecutionOutcome = (typeof PENETRATION_TESTING_EXECUTION_OUTCOMES)[number];
