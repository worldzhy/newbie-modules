import type { NotificationSeverity } from "./notification-center.constants";

/**
 * Host-provided push adapter, injected under the NOTIFICATION_PUSH_PORT token.
 * The notification-center module owns in-app delivery and per-notification
 * settings; the actual chat push is supplied by the host application, which
 * knows its chat platform and its system-chat bindings.
 */
export interface PushDeliveryResult {
  recipientKey: string;
  success: boolean;
  error?: string;
}

export interface NotificationPushPort {
  /**
   * Push a system-scope text message to the host-configured system chats.
   * Returns per-recipient delivery results so the center can record failures
   * and auto-resolve them on later successes.
   *
   * `severity` is the delivery's own severity. The port stays text-only for
   * content, but a host that renders a platform card needs the severity to
   * paint it — without it every pushed card would look equally urgent.
   * Diagnostic pushes (the center's own test) carry no severity.
   */
  pushSystemText(text: string, severity?: NotificationSeverity): Promise<PushDeliveryResult[]>;
}
