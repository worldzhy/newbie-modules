import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  Optional,
} from "@nestjs/common";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { AuditAction, AuditActorType, AuditEvent, AuditLogService } from "@modules/audit/audit-log.service";
import {
  DEFAULT_DELIVERY_RULE_CONDITION,
  DEFAULT_DELIVERY_RULE_PRIORITY,
  DEFAULT_RECOVERY_RULE_CONDITION,
  DEFAULT_RECOVERY_RULE_PRIORITY,
  DELIVERY_RULE_ACTIONS,
  DELIVERY_RULE_PRIORITY_STEP,
  matchesDeliveryCondition,
  PG_UNIQUE_VIOLATION,
  validateDeliveryCondition,
  validateRoutingLabels,
} from "./notification-center.constants";
import type { DeliveryLabels, DeliveryRuleAction, DeliveryVerdict } from "./notification-center.constants";
import {
  CreateDeliveryRuleDto,
  DeliveryRuleDto,
  SimulateDeliveryRequestDto,
  SimulateDeliveryResultDto,
  UpdateDeliveryRuleDto,
} from "./notification-center.dto";

function toRuleDto(rule: {
  id: string;
  priority: number;
  condition: Prisma.JsonValue;
  action: string;
  isEnabled: boolean;
  updatedAt: Date;
}): DeliveryRuleDto {
  return {
    id: rule.id,
    priority: rule.priority,
    condition: rule.condition as DeliveryRuleDto["condition"],
    action: rule.action,
    isEnabled: rule.isEnabled,
    updatedAt: rule.updatedAt,
  };
}

// Retries for a priority collision on rule creation. Concurrent creation is
// operator-scale, so a small bounded retry is enough (R44-09).
const DELIVERY_RULE_PRIORITY_MAX_ATTEMPTS = 3;

/**
 * The ordered delivery rule table (ADR-062). This is the only configuration
 * entity: the first enabled rule whose condition matches decides whether an
 * alert is pushed, and an event that matches nothing is suppressed.
 */
@Injectable()
export class NotificationDeliveryRuleService implements OnApplicationBootstrap {
  private readonly logger = new Logger(NotificationDeliveryRuleService.name);

  constructor(
    private readonly prisma: PrismaService,
    // Optional so the module stays copy-assemblable without the audit module;
    // an assembled host declares "audit" in newbie.module.json's `requires`.
    @Optional()
    private readonly auditLogService?: AuditLogService,
  ) {}

  /**
   * Seed the default rules when the table is empty, so a fresh install keeps
   * pushing high and critical signals (instead of starting from "everything
   * suppressed") and still announces recoveries. `remove()` refuses to delete
   * the last rule, so an empty table only ever exists before this seed runs.
   */
  async onApplicationBootstrap(): Promise<void> {
    const count = await this.prisma.notificationDeliveryRule.count();
    if (count > 0) {
      return;
    }
    try {
      await this.prisma.$transaction([
        this.prisma.notificationDeliveryRule.create({
          data: {
            priority: DEFAULT_DELIVERY_RULE_PRIORITY,
            condition: DEFAULT_DELIVERY_RULE_CONDITION as unknown as Prisma.InputJsonValue,
            action: "deliver",
          },
        }),
        this.prisma.notificationDeliveryRule.create({
          data: {
            priority: DEFAULT_RECOVERY_RULE_PRIORITY,
            condition: DEFAULT_RECOVERY_RULE_CONDITION as unknown as Prisma.InputJsonValue,
            action: "deliver",
          },
        }),
      ]);
      this.logger.log("Seeded the default delivery rules (high+ deliver, resolved deliver)");
    } catch (error: unknown) {
      // A concurrent instance seeded first; the unique priority settles it.
      if ((error as { code?: string })?.code !== PG_UNIQUE_VIOLATION) {
        throw error;
      }
    }
  }

  async list(): Promise<DeliveryRuleDto[]> {
    const rules = await this.prisma.notificationDeliveryRule.findMany({ orderBy: { priority: "asc" } });
    return rules.map(toRuleDto);
  }

  async create(input: CreateDeliveryRuleDto, actorId?: string): Promise<DeliveryRuleDto> {
    this.assertCondition(input.condition);
    this.assertAction(input.action);
    // Priority comes from the current maximum, so two concurrent creates can
    // read the same value and race on the unique index. The loser re-reads and
    // retries instead of surfacing a 500 to the operator (R44-09).
    for (let attempt = 1; ; attempt += 1) {
      const last = await this.prisma.notificationDeliveryRule.findFirst({
        orderBy: { priority: "desc" },
        select: { priority: true },
      });
      try {
        const created = await this.prisma.notificationDeliveryRule.create({
          data: {
            priority: (last?.priority ?? 0) + DELIVERY_RULE_PRIORITY_STEP,
            condition: input.condition as unknown as Prisma.InputJsonValue,
            action: input.action,
            isEnabled: input.isEnabled ?? true,
          },
        });
        // A new rule changes who receives pushes from now on; the row itself is
        // the fact, so only its id is recorded (ADR-084).
        void this.auditLogService?.record(AuditEvent.NOTIFICATION_DELIVERY_RULE_CREATED, {
          actorType: actorId ? AuditActorType.USER : AuditActorType.SYSTEM,
          actorId: actorId ?? null,
          action: AuditAction.CREATE,
          resourceType: Prisma.ModelName.NotificationDeliveryRule,
          resourceId: created.id,
          detail: { ruleId: created.id },
        });
        return toRuleDto(created);
      } catch (error) {
        const retryable =
          (error as { code?: string })?.code === PG_UNIQUE_VIOLATION && attempt < DELIVERY_RULE_PRIORITY_MAX_ATTEMPTS;
        if (!retryable) {
          throw error;
        }
      }
    }
  }

  async update(id: string, input: UpdateDeliveryRuleDto, actorId?: string): Promise<DeliveryRuleDto> {
    if (input.condition !== undefined) {
      this.assertCondition(input.condition);
    }
    if (input.action !== undefined) {
      this.assertAction(input.action);
    }
    await this.getRuleOrThrow(id);
    const updated = await this.prisma.notificationDeliveryRule.update({
      where: { id },
      data: {
        ...(input.condition !== undefined ? { condition: input.condition as unknown as Prisma.InputJsonValue } : {}),
        ...(input.action !== undefined ? { action: input.action } : {}),
        ...(input.isEnabled !== undefined ? { isEnabled: input.isEnabled } : {}),
      },
    });
    // Field names only: the rule body is configuration, and the audit row has
    // to stay free of condition payloads (ADR-084).
    void this.auditLogService?.record(AuditEvent.NOTIFICATION_DELIVERY_RULE_UPDATED, {
      actorType: actorId ? AuditActorType.USER : AuditActorType.SYSTEM,
      actorId: actorId ?? null,
      action: AuditAction.UPDATE,
      resourceType: Prisma.ModelName.NotificationDeliveryRule,
      resourceId: updated.id,
      detail: {
        ruleId: updated.id,
        changedFields: Object.keys(input).filter((field) => input[field as keyof UpdateDeliveryRuleDto] !== undefined),
      },
    });
    return toRuleDto(updated);
  }

  /**
   * Delete one rule. The last rule cannot be deleted: an empty table means
   * "nothing is ever pushed", which is expressed explicitly by disabling the
   * remaining rule (or adding a catch-all suppress rule) instead of by an
   * empty configuration surface.
   *
   * The count and the delete run in one transaction holding a row lock on every
   * rule (R116-03): two concurrent deletes of the last two rules would otherwise
   * both read count = 2 and empty the table, which never re-seeds while the
   * process is running (ADR-062 §7: an empty table only exists before the first
   * seed).
   */
  async remove(id: string, actorId?: string): Promise<{ id: string }> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "module/notification-center"."NotificationDeliveryRule" FOR UPDATE`;
      if (rows.length <= 1) {
        throw new BadRequestException("At least one delivery rule must remain; disable it instead of deleting it.");
      }
      if (!rows.some((row) => row.id === id)) {
        throw new NotFoundException(`Delivery rule not found: ${id}`);
      }
      await tx.notificationDeliveryRule.delete({ where: { id } });
    });
    void this.auditLogService?.record(AuditEvent.NOTIFICATION_DELIVERY_RULE_DELETED, {
      actorType: actorId ? AuditActorType.USER : AuditActorType.SYSTEM,
      actorId: actorId ?? null,
      action: AuditAction.DELETE,
      resourceType: Prisma.ModelName.NotificationDeliveryRule,
      resourceId: id,
      detail: { ruleId: id },
    });
    return { id };
  }

  /**
   * Rewrite the rule order from a complete list of ids. `priority` is unique,
   * so the rewrite runs in two passes through a negative range to avoid
   * colliding with the target values.
   */
  async reorder(ids: string[], actorId?: string): Promise<DeliveryRuleDto[]> {
    const existing = await this.prisma.notificationDeliveryRule.findMany({ select: { id: true } });
    const known = new Set(existing.map((rule) => rule.id));
    if (ids.length !== known.size || new Set(ids).size !== ids.length || ids.some((id) => !known.has(id))) {
      throw new BadRequestException("Rearrange payload must list every delivery rule exactly once.");
    }
    await this.prisma.$transaction([
      ...ids.map((id, index) =>
        this.prisma.notificationDeliveryRule.update({ where: { id }, data: { priority: -(index + 1) } }),
      ),
      ...ids.map((id, index) =>
        this.prisma.notificationDeliveryRule.update({
          where: { id },
          data: { priority: (index + 1) * DELIVERY_RULE_PRIORITY_STEP },
        }),
      ),
    ]);
    // A reorder touches every row, so the event names no single resource and
    // lists the resulting order in `detail` (ADR-084).
    void this.auditLogService?.record(AuditEvent.NOTIFICATION_DELIVERY_RULE_REORDERED, {
      actorType: actorId ? AuditActorType.USER : AuditActorType.SYSTEM,
      actorId: actorId ?? null,
      action: AuditAction.UPDATE,
      detail: { ruleIds: ids },
    });
    return this.list();
  }

  /**
   * The rule decision for one delivery event (ADR-062): the first enabled rule
   * whose condition matches wins; no match suppresses.
   */
  async evaluate(labels: DeliveryLabels): Promise<DeliveryVerdict> {
    const rules = await this.prisma.notificationDeliveryRule.findMany({
      where: { isEnabled: true },
      orderBy: { priority: "asc" },
      select: { id: true, condition: true, action: true },
    });
    for (const rule of rules) {
      if (matchesDeliveryCondition(rule.condition, labels)) {
        return { action: rule.action as DeliveryRuleAction, ruleId: rule.id, reason: "rule" };
      }
    }
    return { action: "suppress", ruleId: null, reason: "no-rule-matched" };
  }

  /**
   * Replay the rule table for one event without touching any state. The
   * ordered model is order-sensitive, so this is the operator's only reliable
   * way to see which rule (if any) decides a real notification.
   */
  async simulate(input: SimulateDeliveryRequestDto, visibleProjectIds: string[]): Promise<SimulateDeliveryResultDto> {
    const labels = input.recordId
      ? await this.labelsFromRecord(input.recordId, visibleProjectIds)
      : this.labelsFromInput(input);
    const rules = await this.prisma.notificationDeliveryRule.findMany({
      where: { isEnabled: true },
      orderBy: { priority: "asc" },
      select: { id: true, condition: true, action: true },
    });
    let matchedIndex: number | null = null;
    let verdict: DeliveryVerdict = { action: "suppress", ruleId: null, reason: "no-rule-matched" };
    for (const [index, rule] of rules.entries()) {
      if (!matchesDeliveryCondition(rule.condition, labels)) {
        continue;
      }
      matchedIndex = index + 1;
      verdict = { action: rule.action as DeliveryRuleAction, ruleId: rule.id, reason: "rule" };
      break;
    }
    // ADR-065 §6: the decision is evaluated per delivery and never frozen.
    // Runtime interception (subscription switch, center switch, push port) is
    // owned by NotificationCenterService; the simulator answers the rule
    // question, which is the order-sensitive part an operator cannot eyeball.
    return {
      labels,
      decision: verdict.action,
      reason: verdict.reason,
      matchedRuleId: verdict.ruleId,
      matchedRuleIndex: matchedIndex,
      ruleCount: rules.length,
      runtimeReason: null,
      delivered: verdict.action === "deliver",
    };
  }

  private async labelsFromRecord(recordId: string, visibleProjectIds: string[]): Promise<DeliveryLabels> {
    const record = await this.prisma.notificationRecord.findUnique({
      where: { id: recordId },
      select: { notificationKey: true, severity: true, projectId: true, status: true, routingLabels: true },
    });
    // A record outside the caller's visible projects reads as not-found, the
    // same way reads and delivery attempts behave, so the simulator cannot be
    // used to inspect another project's events (R39-06).
    if (!record || (record.projectId && !visibleProjectIds.includes(record.projectId))) {
      throw new NotFoundException(`Notification not found: ${recordId}`);
    }
    const routingLabels = this.routingLabelsFromJson(record.routingLabels);
    return {
      state: record.status === "resolved" ? "resolved" : "firing",
      severity: record.severity,
      notificationKey: record.notificationKey,
      projectId: record.projectId ?? undefined,
      ...(routingLabels ? { routingLabels } : {}),
    };
  }

  private labelsFromInput(input: SimulateDeliveryRequestDto): DeliveryLabels {
    if (!input.notificationKey || !input.severity) {
      throw new BadRequestException("Provide either recordId, or both notificationKey and severity.");
    }
    if (input.routingLabels !== undefined) {
      const problems = validateRoutingLabels(input.routingLabels);
      if (problems.length > 0) {
        throw new BadRequestException(`Invalid routing labels: ${problems.join("; ")}`);
      }
    }
    return {
      state: input.state === "resolved" ? "resolved" : "firing",
      severity: input.severity,
      notificationKey: input.notificationKey,
      projectId: input.projectId,
      ...(input.routingLabels ? { routingLabels: input.routingLabels } : {}),
    };
  }

  /** Narrows a persisted routingLabels JSON column back to a string map. */
  private routingLabelsFromJson(value: Prisma.JsonValue): Record<string, string> | undefined {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return undefined;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0 || entries.some(([, entryValue]) => typeof entryValue !== "string")) {
      return undefined;
    }
    return value as Record<string, string>;
  }

  private async getRuleOrThrow(id: string): Promise<void> {
    const rule = await this.prisma.notificationDeliveryRule.findUnique({ where: { id }, select: { id: true } });
    if (!rule) {
      throw new NotFoundException(`Delivery rule not found: ${id}`);
    }
  }

  private assertCondition(condition: unknown): void {
    const problems = validateDeliveryCondition(condition);
    if (problems.length > 0) {
      throw new BadRequestException(`Invalid delivery condition: ${problems.join("; ")}`);
    }
  }

  private assertAction(action: string): void {
    if (!(DELIVERY_RULE_ACTIONS as readonly string[]).includes(action)) {
      throw new BadRequestException(
        `Invalid delivery action: ${action}. Must be one of ${DELIVERY_RULE_ACTIONS.join(", ")}.`,
      );
    }
  }
}
