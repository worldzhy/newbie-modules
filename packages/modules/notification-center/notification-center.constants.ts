/**
 * Severity vocabulary owned by the notification domain (ADR-062). It stays
 * deliberately aligned with the alert domain's five levels, but it is not
 * derived from another module: a vocabulary cross-import would make a change
 * on one side a silent contract change on the other (R47-06).
 */
export const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type NotificationSeverity = (typeof SEVERITIES)[number];

// Severity ranking for threshold comparisons; info is treated as the
// weakest signal so it never pushes an alert on its own.
export const SEVERITY_LEVEL: Record<string, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export const CENTER_SETTING_SINGLETON_ID = 1;
export const DEFAULT_PUSH_ENABLED = false;
export const DEFAULT_NOTIFICATION_PUSH_ENABLED = true;

/**
 * Retention window for `NotificationRecord` and `NotificationDeliveryAttempt`
 * rows. A policy value, identical in every deployment, so it is a code
 * constant rather than a manifest env key (ADR-053).
 */
export const NOTIFICATION_RECORD_RETENTION_DAYS = 90;

// --- Delivery rules (ADR-062) ----------------------------------------------

export const DELIVERY_RULE_ACTIONS = ["deliver", "suppress"] as const;
export type DeliveryRuleAction = (typeof DELIVERY_RULE_ACTIONS)[number];

// Why a delivery decision came out the way it did, stored on the audit row so
// every push or suppression is explainable without replaying the rule table.
export const DELIVERY_DECISION_REASONS = ["rule", "no-rule-matched"] as const;
export type DeliveryDecisionReason = (typeof DELIVERY_DECISION_REASONS)[number];

/** Outcome of evaluating the rule table for one delivery event. */
export interface DeliveryVerdict {
  action: DeliveryRuleAction;
  ruleId: string | null;
  reason: DeliveryDecisionReason | null;
}

// Why a notification that the rules allowed to deliver was nonetheless kept
// in-app (ADR-063). These are environment facts read at delivery time, kept
// apart from the rule decision. Listed in evaluation order: the first match
// wins.
export const DELIVERY_RUNTIME_REASONS = ["subscription-off", "recovery-opt-out", "channel-off", "no-port"] as const;
export type DeliveryRuntimeReason = (typeof DELIVERY_RUNTIME_REASONS)[number];

// Priority of the rule seeded on first boot, and the gap between adjacent
// rules. The UI never shows the number: it drags rows and the API rewrites the
// sequence from the submitted order.
export const DEFAULT_DELIVERY_RULE_PRIORITY = 10;
export const DELIVERY_RULE_PRIORITY_STEP = 10;

/**
 * Default rules seeded when the table is empty, so a fresh install keeps
 * pushing high and critical signals instead of starting from "everything
 * suppressed". The recovery rule deliberately carries no severity floor: a
 * closure must reach the chat even when the firing message stayed in-app, and
 * checking recovery against the then-current table could swallow the closure
 * of an alert announced under an earlier one. They are ordinary rules:
 * operators can edit or delete them.
 */
export const DEFAULT_DELIVERY_RULE_CONDITION: DeliveryCondition = { severityAtLeast: "high" };
export const DEFAULT_RECOVERY_RULE_PRIORITY = 20;
export const DEFAULT_RECOVERY_RULE_CONDITION: DeliveryCondition = { state: "resolved" };

/**
 * Kind of a registered notification (ADR-065 §6). `alert` messages may carry
 * a lifecycle state and use the recovered templates; `event` messages are
 * one-shot and ignore both. Kind only shapes the templates — delivery rules
 * match on the state label, not on the kind.
 */
export const NOTIFICATION_KINDS = ["alert", "event"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/**
 * Runtime guard for a severity crossing the public boundary. The vocabulary is
 * closed and deliberately aligned with the alert domain, but each domain owns
 * its own list; a value outside it is a caller defect, so it is rejected
 * instead of falling back to a default (ADR-062, R47-06).
 */
export function isNotificationSeverity(value: unknown): value is NotificationSeverity {
  return typeof value === "string" && (SEVERITIES as readonly string[]).includes(value);
}

/** Lifecycle values shared with the alert domain and used by rule conditions. */
export const NOTIFICATION_STATES = ["firing", "resolved"] as const;
export type NotificationState = (typeof NOTIFICATION_STATES)[number];

/**
 * Condition of one delivery rule. Absent fields do not filter; an empty
 * collection never matches, so clearing a selector can only narrow the rule
 * (never widen it to "all"). Single values appear only for enumerations and
 * thresholds; collections appear only for multi-select matching.
 */
export interface DeliveryCondition {
  state?: "firing" | "resolved";
  severityAtLeast?: NotificationSeverity;
  notificationKeys?: string[];
  projectIds?: string[];
  routingLabels?: Record<string, string>;
}

/** Labels of one delivery event, matched against a rule condition. */
export interface DeliveryLabels {
  state: "firing" | "resolved";
  severity: string;
  notificationKey: string;
  projectId?: string;
  routingLabels?: Record<string, string>;
}

/**
 * True when the event labels satisfy every condition field. An absent or
 * non-object condition matches everything (a rule without a condition is a
 * catch-all).
 */
export function matchesDeliveryCondition(condition: unknown, labels: DeliveryLabels): boolean {
  if (!condition || typeof condition !== "object") {
    return true;
  }
  const rule = condition as DeliveryCondition;
  if (rule.state && rule.state !== labels.state) {
    return false;
  }
  if (rule.severityAtLeast) {
    const required = SEVERITY_LEVEL[rule.severityAtLeast];
    const actual = SEVERITY_LEVEL[labels.severity];
    if (required === undefined || actual === undefined || actual < required) {
      return false;
    }
  }
  if (rule.notificationKeys) {
    if (rule.notificationKeys.length === 0 || !rule.notificationKeys.includes(labels.notificationKey)) {
      return false;
    }
  }
  if (rule.projectIds) {
    if (rule.projectIds.length === 0 || !labels.projectId || !rule.projectIds.includes(labels.projectId)) {
      return false;
    }
  }
  if (rule.routingLabels) {
    const entries = Object.entries(rule.routingLabels);
    if (entries.length === 0 || !labels.routingLabels) {
      return false;
    }
    if (!entries.every(([key, value]) => labels.routingLabels?.[key] === value)) {
      return false;
    }
  }
  return true;
}

const CONDITION_FIELDS = ["state", "severityAtLeast", "notificationKeys", "projectIds", "routingLabels"] as const;
const CONDITION_STATES = ["firing", "resolved"] as const;

/**
 * Validate a condition submitted through the API. `condition` is a JSON column,
 * so this is the only thing standing between a malformed payload and a rule
 * that silently never matches. Returns the problems found; empty means valid.
 */
export function validateDeliveryCondition(condition: unknown): string[] {
  if (condition === null || typeof condition !== "object" || Array.isArray(condition)) {
    return ["condition must be an object"];
  }
  const rule = condition as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(rule)) {
    if (!(CONDITION_FIELDS as readonly string[]).includes(key)) {
      problems.push(`unknown condition field: ${key}`);
    }
  }
  if (rule.state !== undefined && !(CONDITION_STATES as readonly unknown[]).includes(rule.state)) {
    problems.push(`state must be one of ${CONDITION_STATES.join(", ")}`);
  }
  if (rule.severityAtLeast !== undefined && !(SEVERITIES as readonly unknown[]).includes(rule.severityAtLeast)) {
    problems.push(`severityAtLeast must be one of ${SEVERITIES.join(", ")}`);
  }
  for (const key of ["notificationKeys", "projectIds"] as const) {
    const value = rule[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.length === 0)) {
      problems.push(`${key} must be an array of non-empty strings`);
    }
  }
  if (rule.routingLabels !== undefined) {
    const routingLabels = rule.routingLabels;
    if (routingLabels === null || typeof routingLabels !== "object" || Array.isArray(routingLabels)) {
      problems.push("routingLabels must be an object of string values");
    } else if (Object.values(routingLabels).some((value) => typeof value !== "string")) {
      problems.push("routingLabels must be an object of string values");
    }
  }
  return problems;
}

// --- Routing labels (ADR-101) ----------------------------------------------

/** Key grammar of a routing label crossing the notify boundary. */
export const ROUTING_LABEL_KEY_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;
/** Maximum routing label entries accepted on one delivery. */
export const ROUTING_LABEL_MAX_ENTRIES = 20;
/** Maximum length of one routing label value. */
export const ROUTING_LABEL_MAX_VALUE_LENGTH = 200;
/**
 * Built-in label carried next to routingLabels (template selection and chat
 * subscription matching); it is reserved and must not appear inside the map.
 */
export const NOTIFICATION_KEY_LABEL = "notificationKey";

/**
 * Validate routing labels on the notify boundary. Returns the problems found;
 * empty means valid. Rejecting instead of dropping keeps caller defects visible.
 */
export function validateRoutingLabels(value: unknown): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return ["routingLabels must be an object of string values"];
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const problems: string[] = [];
  if (entries.length > ROUTING_LABEL_MAX_ENTRIES) {
    problems.push(`routingLabels must contain at most ${ROUTING_LABEL_MAX_ENTRIES} entries`);
  }
  for (const [key, labelValue] of entries) {
    if (!ROUTING_LABEL_KEY_PATTERN.test(key)) {
      problems.push(`routingLabels key "${key}" must match ${ROUTING_LABEL_KEY_PATTERN.source}`);
    } else if (key === NOTIFICATION_KEY_LABEL) {
      problems.push(`routingLabels must not use the reserved key "${NOTIFICATION_KEY_LABEL}"`);
    }
    if (
      typeof labelValue !== "string" ||
      labelValue.length === 0 ||
      labelValue.length > ROUTING_LABEL_MAX_VALUE_LENGTH
    ) {
      problems.push(
        `routingLabels value for "${key}" must be a non-empty string of at most ${ROUTING_LABEL_MAX_VALUE_LENGTH} characters`,
      );
    }
  }
  return problems;
}

// Delivery scope of a notification. "system" notifications are platform-wide
// (no owning project) and are configured at the top level; "project"
// notifications are produced by a project and routed to that project's bound
// chats by the host.
export const NOTIFICATION_SCOPES = ["system", "project"] as const;
export type NotificationScope = (typeof NOTIFICATION_SCOPES)[number];
export const DEFAULT_NOTIFICATION_SCOPE: NotificationScope = "project";

// Injection token for the host-provided push adapter. The notification-center
// module owns in-app delivery and per-notification settings; the actual chat
// push is supplied by the host application, which knows its chat platform.
export const NOTIFICATION_PUSH_PORT = "NOTIFICATION_PUSH_PORT";

// Injection token for the host-provided visibility adapter. Notification records
// are platform-wide rows; the host knows which projects a user belongs to, so it
// supplies this port to keep project-scoped rows scoped to their members.
export const NOTIFICATION_VISIBILITY_PORT = "NOTIFICATION_VISIBILITY_PORT";

export interface NotificationVisibilityPort {
  /** Project ids the caller is a member of. An empty array means "none". */
  visibleProjectIds(userId: string): Promise<string[]>;
}

// Postgres unique violation code, used to treat concurrent declaration of the
// same notification as a no-op.
export const PG_UNIQUE_VIOLATION = "P2002";
