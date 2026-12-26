import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import {
  NOTIFICATION_PUSH_PORT,
  NOTIFICATION_RECORD_RETENTION_DAYS,
  PG_UNIQUE_VIOLATION,
  SEVERITIES,
  isNotificationSeverity,
  validateRoutingLabels,
} from "./notification-center.constants";
import type {
  DeliveryDecisionReason,
  DeliveryRuleAction,
  DeliveryRuntimeReason,
  NotificationSeverity,
  NotificationState,
} from "./notification-center.constants";
import {
  ListNotificationsRequestDto,
  ListNotificationsResponseDto,
  MarkAllNotificationsReadResponseDto,
  MarkNotificationReadResponseDto,
  NotificationCenterSettingDto,
  NotificationDeliveryAttemptDto,
  NotificationPushFailureDto,
  SimulateDeliveryRequestDto,
  SimulateDeliveryResultDto,
  TestPushResultDto,
  UnreadCountResponseDto,
  UpdateNotificationCenterSettingDto,
} from "./notification-center.dto";
import { NotificationRegistryService } from "./notification-center-registry.service";
import { NotificationDeliveryRuleService } from "./notification-center-delivery-rule.service";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";
import { AuditLogService } from "@modules/audit/audit-log.service";
import { NotificationCenterMasterSwitch } from "./notification-center-master-switch";
import { NotificationPushFailures } from "./notification-center-push-failures";
import { NotificationRecordQuery } from "./notification-center-record-query";
import {
  describeSuppression,
  isSafeNotificationLink,
  renderTemplate,
  resolveRuntimeReason,
} from "./notification-center-delivery-runtime";
import type { NotificationPushPort, PushDeliveryResult } from "./notification-center-push.types";

export type { NotificationPushPort, PushDeliveryResult } from "./notification-center-push.types";

// The prune walks every old row, so it runs on the notify path at most once an
// hour instead of once per delivery (R47-04 follows the event-emitter pattern).
const RECORD_PRUNE_INTERVAL_MS = 60 * 60_000;

export interface NotifyInput {
  /** Key of a registered notification. */
  notificationKey: string;
  /** Values interpolated into the notification's title/detail templates. */
  context?: Record<string, unknown>;
  /**
   * Severity of this delivery. Required: the producer owns the value and a
   * missing one is a caller defect, not a case for a default (ADR-062).
   */
  severity: (typeof SEVERITIES)[number];
  /** Optional project/tenant scope used for filtering. */
  projectId?: string;
  /** Deep-link the frontend opens when the notification is clicked. */
  link?: string;
  /**
   * Routing labels carried by the event (ADR-101), matched by delivery rule
   * conditions and forwarded to host push routing. Validated on the boundary:
   * keys `[a-zA-Z0-9._-]{1,64}`, non-empty values <= 200, at most 20 entries;
   * `notificationKey` is reserved and forbidden inside this map.
   */
  routingLabels?: Record<string, string>;
  /**
   * Optional idempotency key. When provided, a second notify() with the same
   * key is a no-op (the existing record is returned).
   */
  deduplicationKey?: string;
  /**
   * Lifecycle state of an alert-kind notification (ADR-065 §6). Drives the
   * recovered templates and the `state` label matched by delivery rules.
   * Ignored for event-kind notifications; defaults to "firing".
   */
  state?: NotificationState;
  /** Where this delivery came from (ADR-065): "alert" or "event". */
  sourceType?: string;
  /** Id of the origin object (Alert.id for alert deliveries); no foreign key. */
  sourceRef?: string;
  /**
   * Project scope resolved by the calling controller for the HTTP delivery
   * endpoint. Internal job callers omit it because they act on behalf of the
   * platform and target projects directly.
   */
  visibleProjectIds?: string[];
}

export interface NotifyResult {
  /** The created record id, or the existing one when deduplicated. */
  id: string;
  /** True when the deduplication key already existed and no row was created. */
  deduplicated: boolean;
  /** Delivery verdict of the alert this event belongs to (ADR-062). */
  decision: DeliveryRuleAction;
  /** Why the verdict came out that way; null only for pre-P1 frozen verdicts. */
  reason: DeliveryDecisionReason | null;
  /**
   * Why a notification the rules allowed to deliver was nonetheless kept
   * in-app (ADR-063); null when the delivery went through (or was deduplicated).
   */
  runtimeReason: DeliveryRuntimeReason | null;
}

@Injectable()
export class NotificationCenterService {
  private readonly logger = new Logger(NotificationCenterService.name);
  private readonly retentionDays = NOTIFICATION_RECORD_RETENTION_DAYS;
  private lastPruneAt = 0;
  private readonly pushFailures: NotificationPushFailures;
  private readonly masterSwitch: NotificationCenterMasterSwitch;
  private readonly records: NotificationRecordQuery;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: NotificationRegistryService,
    private readonly deliveryRules: NotificationDeliveryRuleService,
    @Optional()
    @Inject(NOTIFICATION_PUSH_PORT)
    private readonly pushPort?: NotificationPushPort,
    // Optional so the module stays copy-assemblable without the audit module;
    // an assembled host declares "audit" in newbie.module.json's `requires`.
    @Optional()
    auditLogService?: AuditLogService,
  ) {
    this.pushFailures = new NotificationPushFailures(this.prisma);
    this.masterSwitch = new NotificationCenterMasterSwitch(
      this.prisma,
      this.pushFailures,
      this.pushPort,
      auditLogService,
    );
    this.records = new NotificationRecordQuery(this.prisma);
  }

  /**
   * Replay the rule table and report the real-time gates next to it (R39-12).
   * The rule verdict alone is not the final answer: a delivery the rules allow
   * can still be kept in-app by the subscription switch, the center switch or
   * a missing push port, and an operator reading only "deliver" would believe
   * the message went out.
   */
  async simulateDelivery(
    input: SimulateDeliveryRequestDto,
    visibleProjectIds: string[],
  ): Promise<SimulateDeliveryResultDto> {
    const result = await this.deliveryRules.simulate(input, visibleProjectIds);
    let runtimeReason: DeliveryRuntimeReason | null = null;
    if (result.decision === "deliver") {
      const declaration = this.registry.get(result.labels.notificationKey);
      const [setting, center] = await Promise.all([
        this.prisma.notificationSetting.findUnique({ where: { key: result.labels.notificationKey } }),
        this.masterSwitch.readCenterSetting(),
      ]);
      if (declaration && setting) {
        runtimeReason = resolveRuntimeReason({
          scope: setting.scope,
          notificationPushEnabled: setting.isPushEnabled,
          centerPushEnabled: center.isPushEnabled,
          resolved: result.labels.state === "resolved",
          declaration,
          hasPushPort: Boolean(this.pushPort),
        });
      }
    }
    return {
      ...result,
      runtimeReason,
      delivered: result.decision === "deliver" && runtimeReason === null,
    };
  }

  // --- Delivery ------------------------------------------------------------

  /**
   * Produce one notification record from a registered notification. The
   * notification's templates are rendered with `context`; the record is always
   * persisted, and the delivery decision only gates push, so a suppressed
   * low-severity signal never disappears from the in-app bell.
   *
   * Rules are evaluated per delivery (ADR-065 §6): the alert lives in its own
   * domain, so firing and resolved carry the same severity and the same rule
   * table judges both. The seeded table separates them by state all the same —
   * the recovery rule has no severity floor — so a closure is announced even
   * for a signal that stayed in-app; losing a recovery is worse than an extra
   * one. Each recorded delivery writes one audit attempt. System-scope
   * notifications are pushed through the host-provided push port; project-scope
   * push routing is owned by the host (per-project chat bindings) and reads
   * `decision` from the result.
   */
  async notify(input: NotifyInput): Promise<NotifyResult> {
    const declared = this.registry.get(input.notificationKey);
    if (!declared) {
      throw new NotFoundException(`Notification is not registered: ${input.notificationKey}`);
    }

    // Severity is owned by the producer and is required (ADR-062). A missing or
    // unknown value is a caller defect; falling back to a default would let the
    // notification domain define severity again.
    if (!isNotificationSeverity(input.severity)) {
      throw new BadRequestException(`Invalid notification severity: ${String(input.severity)}`);
    }
    const severity = input.severity;

    // The HTTP delivery endpoint accepts a client-supplied projectId: it must
    // be the caller's own project, otherwise a permission holder could inject
    // notifications into an unrelated project (R5-P2-02).
    if (input.projectId && input.visibleProjectIds) {
      this.records.assertProjectVisible(input.visibleProjectIds, input.projectId);
    }
    // Links are rendered as an anchor in the frontend; only site-relative
    // paths and http(s) URLs are allowed so a stored `javascript:` link can
    // never become a click target (R5-P2-02).
    if (input.link && !isSafeNotificationLink(input.link)) {
      throw new BadRequestException(`Notification link scheme is not allowed: ${input.link}`);
    }
    if (input.routingLabels !== undefined) {
      const problems = validateRoutingLabels(input.routingLabels);
      if (problems.length > 0) {
        throw new BadRequestException(`Invalid routing labels: ${problems.join("; ")}`);
      }
    }

    const setting = await this.prisma.notificationSetting.findUnique({ where: { key: input.notificationKey } });
    if (!setting) {
      throw new NotFoundException(`Notification declaration missing in database: ${input.notificationKey}`);
    }

    const center = await this.masterSwitch.getOrCreateCenterSetting();

    // Lifecycle state (ADR-065 §6). Event-kind notifications have no lifecycle,
    // so a state passed for one is ignored.
    const state: NotificationState = declared.kind === "alert" ? (input.state ?? "firing") : "firing";
    const resolved = state === "resolved";

    const verdict = await this.deliveryRules.evaluate({
      state,
      severity,
      notificationKey: input.notificationKey,
      projectId: input.projectId,
      ...(input.routingLabels ? { routingLabels: input.routingLabels } : {}),
    });
    if (verdict.action === "suppress") {
      this.logger.debug(`Notification ${input.notificationKey} recorded without push: ${describeSuppression(verdict)}`);
    }

    // ADR-051: resolved messages prefer the declaration's recovered template
    // overrides so a recovery reads "…recovered" instead of rendering the
    // firing template with a zero count.
    const titleTemplate = (resolved && declared.recoveredTitleTemplate) || declared.titleTemplate;
    const detailTemplate = (resolved && declared.recoveredDetailTemplate) || declared.detailTemplate;
    const title = renderTemplate(titleTemplate, input.context);
    const detail = detailTemplate ? renderTemplate(detailTemplate, input.context) : null;

    const data = {
      notificationKey: input.notificationKey,
      severity,
      title,
      detail,
      payload: (input.context ?? null) as unknown as Prisma.InputJsonValue,
      routingLabels: (input.routingLabels ?? null) as unknown as Prisma.InputJsonValue,
      deduplicationKey: input.deduplicationKey ?? null,
      projectId: input.projectId ?? null,
      link: input.link ?? null,
      status: state,
      recoveredAt: resolved ? new Date() : null,
      sourceType: input.sourceType ?? null,
      sourceRef: input.sourceRef ?? null,
    };

    let recordId: string;
    let deduplicated = false;

    if (input.deduplicationKey) {
      try {
        const created = await this.prisma.notificationRecord.create({ data, select: { id: true } });
        recordId = created.id;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === PG_UNIQUE_VIOLATION) {
          const existing = await this.prisma.notificationRecord.findUnique({
            where: { deduplicationKey: input.deduplicationKey },
            select: { id: true },
          });
          // The unique violation proved another writer won the race; if that
          // row is gone by now the result is ambiguous, so report it instead of
          // returning an empty id marked as deduplicated (R39-09).
          if (!existing) {
            throw new ConflictException(
              `Notification ${input.deduplicationKey} was written concurrently and is no longer readable.`,
            );
          }
          recordId = existing.id;
          deduplicated = true;
        } else {
          throw error;
        }
      }
    } else {
      const created = await this.prisma.notificationRecord.create({ data, select: { id: true } });
      recordId = created.id;
    }

    let runtimeReason: DeliveryRuntimeReason | null = null;

    if (!deduplicated) {
      await this.pruneExpiredRecords();
      // ADR-063: the real-time segment runs only when the rules allow delivery.
      // The first matching environment fact wins and is recorded next to the
      // rule decision, so "delivered by the rules but kept in-app" is explainable.
      if (verdict.action === "deliver") {
        runtimeReason = resolveRuntimeReason({
          scope: setting.scope,
          notificationPushEnabled: setting.isPushEnabled,
          centerPushEnabled: center.isPushEnabled,
          resolved,
          declaration: declared,
          hasPushPort: Boolean(this.pushPort),
        });
      }
      if (runtimeReason) {
        this.logger.debug(`Notification ${input.notificationKey} kept in-app: ${runtimeReason}`);
      }

      // One audit row per delivery decision (ADR-062/063) so every push,
      // suppression or real-time interception is explainable after the fact.
      await this.prisma.notificationDeliveryAttempt.create({
        data: {
          recordId,
          decision: verdict.action,
          reason: verdict.reason,
          ruleId: verdict.ruleId,
          runtimeReason,
        },
      });
      await this.dispatchPush(setting.scope, verdict.action, runtimeReason, title, detail, recordId, input.severity);
    }

    return {
      id: recordId,
      deduplicated,
      decision: verdict.action,
      reason: verdict.reason,
      runtimeReason,
    };
  }

  private async dispatchPush(
    scope: string,
    decision: DeliveryRuleAction,
    runtimeReason: DeliveryRuntimeReason | null,
    title: string,
    detail: string | null,
    recordId: string,
    severity: NotificationSeverity,
  ): Promise<void> {
    if (decision !== "deliver" || runtimeReason !== null) {
      return;
    }
    // Only system-scope notifications push through the center; project-scope
    // deliveries are routed to the owning project's bound chats by the host.
    if (scope !== "system" || !this.pushPort) {
      return;
    }
    const text = detail ? `${title}\n${detail}` : title;
    let results: PushDeliveryResult[];
    try {
      results = await this.pushPort.pushSystemText(text, severity);
    } catch (error) {
      // Adapter-level failure (DB down while enumerating bindings, chat client
      // crash, etc.). The NotificationRecord is already persisted at this
      // point; record a generic failure row so the orphan is visible instead
      // of silently disappearing.
      const message = getErrorMessage(error);
      await this.pushFailures.recordFailure(recordId, "__adapter__", `Push adapter failed: ${message}`);
      return;
    }
    // Per-recipient writes are independent (different recipientKeys, no row
    // conflict). Run in parallel instead of serializing N roundtrips.
    await Promise.all(
      results.map(async (result) => {
        if (!result.success) {
          await this.pushFailures.recordFailure(recordId, result.recipientKey, result.error ?? "unknown error");
        } else {
          await this.pushFailures.resolveFailures(result.recipientKey);
        }
      }),
    );
  }

  // --- Center settings -----------------------------------------------------

  async getCenterSettings(): Promise<NotificationCenterSettingDto> {
    return this.masterSwitch.getCenterSettings();
  }

  async updateCenterSettings(
    body: UpdateNotificationCenterSettingDto,
    actorId?: string,
  ): Promise<NotificationCenterSettingDto> {
    return this.masterSwitch.updateCenterSettings(body, actorId);
  }

  async testPush(): Promise<TestPushResultDto> {
    return this.masterSwitch.testPush();
  }

  // --- Notification reads --------------------------------------------------

  /**
   * Lazy retention, following the event-emitter module: prune on the notify
   * path, throttled in-process so a busy producer does not scan the history on
   * every delivery. Attempts carry no foreign key to the record, so they are
   * deleted explicitly; receipts and push failures cascade with the record.
   */
  private async pruneExpiredRecords(): Promise<void> {
    const now = Date.now();
    if (now - this.lastPruneAt < RECORD_PRUNE_INTERVAL_MS) {
      return;
    }
    this.lastPruneAt = now;
    const cutoff = new Date(now - this.retentionDays * 24 * 60 * 60_000);
    try {
      const attempts = await this.prisma.notificationDeliveryAttempt.deleteMany({
        where: { createdAt: { lt: cutoff } },
      });
      const records = await this.prisma.notificationRecord.deleteMany({ where: { createdAt: { lt: cutoff } } });
      if (attempts.count > 0 || records.count > 0) {
        this.logger.log(
          `Pruned ${records.count} notification record(s) and ${attempts.count} delivery attempt(s) older than ${this.retentionDays} days.`,
        );
      }
    } catch (error) {
      this.logger.error(`Notification retention prune failed: ${getErrorMessage(error)}`);
    }
  }

  async list(
    userId: string,
    visibleProjectIds: string[],
    query: ListNotificationsRequestDto,
  ): Promise<ListNotificationsResponseDto> {
    return this.records.list(userId, visibleProjectIds, query);
  }

  async unreadCount(userId: string, visibleProjectIds: string[]): Promise<UnreadCountResponseDto> {
    return this.records.unreadCount(userId, visibleProjectIds);
  }

  async markRead(userId: string, id: string, visibleProjectIds: string[]): Promise<MarkNotificationReadResponseDto> {
    return this.records.markRead(userId, id, visibleProjectIds);
  }

  /**
   * Mark every unread record the caller can see. The scan is paginated: the
   * earlier single-shot read materialised every unread id before writing, which
   * grew unbounded with the record table. Each page writes its receipts before
   * the next read, so `receipts: none` stops matching them and the loop
   * converges.
   */
  async markAllRead(userId: string, visibleProjectIds: string[]): Promise<MarkAllNotificationsReadResponseDto> {
    return this.records.markAllRead(userId, visibleProjectIds);
  }

  // --- Delivery audit -------------------------------------------------------

  /**
   * The recorded delivery decision of one notification record (ADR-062). The
   * record list stays lean; the detail panel expands this on demand.
   */
  async getDeliveryAttempt(
    userId: string,
    id: string,
    visibleProjectIds: string[],
  ): Promise<NotificationDeliveryAttemptDto | null> {
    return this.records.getDeliveryAttempt(userId, id, visibleProjectIds);
  }

  // --- Push failure tracking -------------------------------------------------

  /**
   * Record a push failure for a recipient. Called by the center itself after
   * system-scope pushes, and exposed for hosts to report project-scope push
   * failures.
   */
  async recordFailure(notificationRecordId: string | null, recipientKey: string, error: string): Promise<void> {
    return this.pushFailures.recordFailure(notificationRecordId, recipientKey, error);
  }

  /**
   * Auto-resolve all historical failures for a recipient when it later succeeds.
   */
  async resolveFailures(recipientKey: string): Promise<void> {
    return this.pushFailures.resolveFailures(recipientKey);
  }

  /**
   * List unresolved push failures with linked notification title when available.
   */
  async listUnresolved(): Promise<NotificationPushFailureDto[]> {
    return this.pushFailures.listUnresolved();
  }
}
