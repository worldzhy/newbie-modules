import type {
  PenetrationTestingBudget,
  PenetrationTestingEnvironment,
  PenetrationTestingExecutionOutcome,
  PenetrationTestingLevel,
  PenetrationTestingTestObjectKind,
} from "../penetration-testing.constants";

/**
 * Value shapes shared by the three host ports of penetration-testing
 * (ADR-075 §5). They describe target semantics and engine-neutral observations
 * only: no engine name, image, proxy address or credential ever crosses this
 * boundary. The host owns resolution, SSRF checks, containers and egress.
 */

/** Daily window: `startTime`/`endTime` are `HH:mm` in `timezone`; an end ≤ start crosses midnight. */
export interface PenetrationTestingMaintenanceWindow {
  startTime: string;
  endTime: string;
  timezone: string;
}

/** Immutable input captured when a run is created (ADR-082). */
export interface PenetrationTestingConfigurationSnapshot {
  allowedCidrs: string[];
  findingId?: string;
  attackClass?: string;
  /** L3 only: the approved coordinate to verify (ADR-085 D1). */
  findingLocation?: PenetrationTestingFindingLocation;
  maintenanceWindow?: PenetrationTestingMaintenanceWindow;
  playbookId?: string;
  testObjectId?: string;
}

/**
 * Where a verifiable finding lives inside the target (ADR-085 D1/D2, ADR-094):
 * the approved URL, the injection point and — for POST coordinates — the
 * controlled request template frozen from the finding's own verificationTarget.
 * Engine parameters are still translated by the runner, so no engine vocabulary
 * enters the contract.
 */
export interface PenetrationTestingFindingLocation {
  url: string;
  /** Absent means GET; only GET and POST are verifiable (ADR-094). */
  method?: "GET" | "POST";
  /** Name of the injection point to verify; absent means the whole response. */
  parameter?: string;
  /**
   * POST only (ADR-094): the controlled body template. Field values are sent
   * verbatim; the engine injects into the named `parameter` field only.
   */
  request?: PenetrationTestingRequestTemplate;
}

/** Controlled POST body template (ADR-094): form or JSON, string fields only. */
export interface PenetrationTestingRequestTemplate {
  contentType: "application/x-www-form-urlencoded" | "application/json";
  fields: Record<string, string>;
}

/**
 * What one dispatch chooses beyond the target's saved execution scope (ADR-082).
 * Which of these a level accepts is decided by the level, not by the caller.
 */
export interface PenetrationTestingRunInputs {
  findingId?: string;
  attackClass?: string;
  playbookId?: string;
  testObjectId?: string;
}

/** The normalized target a run may touch. */
export interface PenetrationTestingTargetDescriptor {
  /** Canonical origin (`scheme://host[:port]`), same normalization as web-origin. */
  origin: string;
  /** Declared ports; empty means the scheme default. */
  ports: number[];
  /** Role → relative path, resolved from the asset material. */
  pathRoles: Record<string, string>;
  environment: PenetrationTestingEnvironment;
}

/** What the host actually resolved and ran, captured before execution starts. */
export interface PenetrationTestingExecutionSnapshot {
  host: string;
  resolvedIps: string[];
  ports: number[];
  resolvedAt: string;
  proxyPolicyId: string;
  engineVersions: Record<string, string>;
}

/** One raw engine finding, before criterion mapping and severity normalization. */
export interface PenetrationTestingEngineFinding {
  engine: string;
  engineVersion: string;
  ruleId: string;
  ruleName?: string;
  /** Engine-native severity label (e.g. "medium", "High", "3"). */
  severityRaw: string;
  /** CVSS base score when the engine provides one. */
  cvssScore?: number;
  title: string;
  detail?: string;
  /** Stable location inside the target, e.g. "https://host/login?q=". */
  location: string;
  evidenceRefs?: string[];
  /** Engine tags, used by the deterministic criterion mapping. */
  tags?: string[];
  /**
   * The concrete coordinate this finding can be verified at (ADR-085 D2).
   * Whether that may start an L3 run is still decided by the module's
   * criterion → attackClass table, never by the presence of this field.
   */
  verificationTarget?: PenetrationTestingFindingLocation;
}

/** One engine-neutral observation the judgment may consume as evidence. */
export interface PenetrationTestingObservation {
  id: string;
  summary: string;
  payload?: Record<string, unknown>;
}

export interface PenetrationTestingExecutionFacts {
  snapshot: PenetrationTestingExecutionSnapshot;
  engineVersions: Record<string, string>;
  requestCount: number;
  outcome: PenetrationTestingExecutionOutcome;
}

/** A scan request for L1–L3; L4 uses the destructive-action port instead. */
export interface PenetrationTestingScanRequest {
  target: PenetrationTestingTargetDescriptor;
  level: PenetrationTestingLevel;
  standardKey: string;
  /** Source configuration id for correlation; values come only from the snapshot. */
  configurationId: string;
  configuration: PenetrationTestingConfigurationSnapshot;
  budget: PenetrationTestingBudget;
}

export interface PenetrationTestingScanResult {
  execution: PenetrationTestingExecutionFacts;
  observations: PenetrationTestingObservation[];
  findings: PenetrationTestingEngineFinding[];
}

/** The disposable, unexpired L4 object a fixed playbook may destroy. */
export interface PenetrationTestingTestObjectDescriptor {
  kind: PenetrationTestingTestObjectKind;
  locator: Record<string, unknown>;
  cleanupLocator?: Record<string, unknown> | null;
}

export interface PenetrationTestingDestructiveActionRequest {
  target: PenetrationTestingTargetDescriptor;
  playbookId: string;
  playbookVersion: string;
  testObject: PenetrationTestingTestObjectDescriptor;
  /** Source configuration id for correlation; values come only from the snapshot. */
  configurationId: string;
  configuration: PenetrationTestingConfigurationSnapshot;
  /** Unique marker of this action, used to locate and clean up its effects. */
  marker: string;
  budget: PenetrationTestingBudget;
}

export interface PenetrationTestingDestructiveActionResult {
  execution: PenetrationTestingExecutionFacts;
  /** State observed before the action, as the host recorded it. */
  before: string;
  /** State observed after the action. */
  after: string;
  cleanup: { attempted: boolean; succeeded: boolean; detail?: string };
  evidenceRefs: string[];
  outcome: "SUCCEEDED" | "FAILED" | "KILLED" | "CLEANUP_FAILED";
  /** Raw engine findings produced while proving the impact, if any. */
  findings?: PenetrationTestingEngineFinding[];
}
