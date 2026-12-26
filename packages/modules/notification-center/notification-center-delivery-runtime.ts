import type { DeliveryDecisionReason, DeliveryRuntimeReason } from "./notification-center.constants";
import type { RegisteredNotification } from "./notification-center-registry.service";

// Links stored on a notification are rendered as anchors. Site-relative paths
// and http(s) URLs are the only forms the UI can open safely (R5-P2-02).
// The path checks mirror isSafeInternalPath / isSafeRedirectPath (R34-15):
// browsers normalize "/\evil.com" into "//evil.com", and WHATWG URL parsing
// strips tab/newline/CR, so backslashes and C0 control characters are rejected
// rather than repaired.
export function isSafeNotificationLink(link: string): boolean {
  if (link.startsWith("/")) {
    if (link.startsWith("//")) return false;
    if (link.includes("\\")) return false;
    if (/[\u0000-\u001f\u007f]/.test(link)) return false;
    return true;
  }
  try {
    const url = new URL(link);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Replace {{key}} placeholders in a template with values from the context.
 * Missing keys render as empty strings so a single template can be reused
 * across callers that provide different context shapes.
 */
export function renderTemplate(template: string, context?: Record<string, unknown>): string {
  if (!context) {
    return template;
  }
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) => {
    const value = context[key];
    if (value === undefined || value === null) {
      return "";
    }
    return String(value);
  });
}

/** Human-readable form of a suppress decision, for the debug log. */
export function describeSuppression(verdict: { reason: DeliveryDecisionReason | null; ruleId: string | null }): string {
  return verdict.reason === "no-rule-matched"
    ? "no enabled rule matched the event"
    : `rule ${verdict.ruleId} decided suppress`;
}

/**
 * Real-time segment of the delivery decision (ADR-063). Environment facts
 * read at delivery time, in fixed order: the first match wins. Only runs
 * when the rule decision is "deliver". Timing windows live in the alert
 * domain now (rhythm and per-source pause); there is no silence reason here.
 */
export function resolveRuntimeReason(input: {
  scope: string;
  notificationPushEnabled: boolean;
  centerPushEnabled: boolean;
  resolved: boolean;
  declaration: RegisteredNotification;
  hasPushPort: boolean;
}): DeliveryRuntimeReason | null {
  if (!input.notificationPushEnabled) {
    return "subscription-off";
  }
  if (input.resolved && input.declaration.notifyOnRecovery === false) {
    return "recovery-opt-out";
  }
  // Only system-scope deliveries go through the center's port, so the master
  // switch only intercepts those; the host routes project-scope pushes and
  // the switch does not gate them (R49-04). Recording "channel-off" for a
  // project delivery would contradict what actually happened.
  if (input.scope === "system" && !input.centerPushEnabled) {
    return "channel-off";
  }
  if (input.scope === "system" && !input.hasPushPort) {
    return "no-port";
  }
  return null;
}
