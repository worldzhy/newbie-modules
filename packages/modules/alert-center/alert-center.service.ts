import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";
import {
  ALERT_NOTIFICATION_PORT,
  ALERT_STATES,
  PG_UNIQUE_VIOLATION,
  buildAlertFingerprint,
  isAlertSeverity,
  isNotificationPaused,
  nextNotificationAt,
} from "./alert-center.constants";
import type { AlertNotificationPort, AlertSeverity, AlertState } from "./alert-center.constants";
import { AlertSourceRegistryService } from "./alert-source-registry.service";
import type { RegisteredAlertSource } from "./alert-source-registry.service";
import { AuditActorType, AuditLogService } from "@modules/audit/audit-log.service";
import {
  AlertDto,
  AlertSourceDto,
  ListAlertsRequestDto,
  ListAlertsResponseDto,
  UpdateAlertSourceDto,
} from "./alert-center.dto";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

// Upper bound on one page of the firing-alert projection a producer reconciles
// (R44-11). Producers that must see every row page through it with `afterId`
// instead of raising the bound (R49-05), so a source with more firing rows than
// this still converges.
export const MAX_FIRING_ALERTS = 500;

export interface RaiseAlertInput {
  /** Registered producer key, e.g. "url-check". */
  source: string;
  /** Stable key of one alert inside its source, e.g. the checked URL id. */
  alertKey: string;
  /** Opaque scope (project / tenant / platform) owned by the host. */
  scopeId?: string;
  severity: AlertSeverity;
  /** Route and display labels for the notification domain; never used for alert filtering. */
  labels?: Record<string, string>;
  /** Opaque rendering context (url, error text, counts); the module does not interpret it. */
  data?: Record<string, unknown>;
  /** Overrides the source rhythm for this lifecycle. */
  repeatIntervalMinutes?: number;
}

export interface RaiseAlertResult {
  id: string;
  state: AlertState;
  /** True when this call opened a new lifecycle instead of touching a running one. */
  isNew: boolean;
}

export interface ResolveAlertInput {
  source: string;
  alertKey: string;
  scopeId?: string;
  resolvedAt?: Date;
}

export interface FiringAlertRef {
  id: string;
  scopeId: string | null;
  /** Producer-owned labels; the module never interprets them. */
  labels: Record<string, string>;
}

interface AlertRow {
  id: string;
  source: string;
  scopeId: string | null;
  severity: string;
  labels: Prisma.JsonValue;
  data: Prisma.JsonValue | null;
  state: string;
  repeatIntervalMinutes: number;
  nextNotificationAt: Date | null;
  lastNotificationAt: Date | null;
  reminderCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  resolvedAt: Date | null;
  occurrences: number;
  createdAt: Date;
}

function toAlertDto(row: AlertRow): AlertDto {
  return {
    id: row.id,
    source: row.source,
    scopeId: row.scopeId,
    severity: row.severity,
    labels: (row.labels ?? {}) as Record<string, string>,
    data: (row.data ?? null) as Record<string, unknown> | null,
    state: row.state,
    repeatIntervalMinutes: row.repeatIntervalMinutes,
    nextNotificationAt: row.nextNotificationAt,
    lastNotificationAt: row.lastNotificationAt,
    reminderCount: row.reminderCount,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    resolvedAt: row.resolvedAt,
    occurrences: row.occurrences,
    createdAt: row.createdAt,
  };
}

/**
 * Alert identity, state machine, reminder rhythm and per-source pause
 * (ADR-065). Alerts are produced by their own producers, never by
 * notification delivery; the notification domain is called through
 * `AlertNotificationPort` after a state change, and the host binds the adapter
 * that maps `(source, state)` to a notification key.
 */
@Injectable()
export class AlertCenterService {
  private readonly logger = new Logger(AlertCenterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sources: AlertSourceRegistryService,
    @Optional()
    @Inject(ALERT_NOTIFICATION_PORT)
    private readonly notificationPort?: AlertNotificationPort,
    // Optional so the module stays copy-assemblable without the audit module;
    // an assembled host declares it in newbie.module.json's `requires`.
    @Optional()
    private readonly auditLog?: AuditLogService,
  ) {}

  // --- Lifecycle -----------------------------------------------------------

  /**
   * Open or advance one alert lifecycle (ADR-065 §3). A running alert only
   * moves `lastSeenAt` and `occurrences` — the reminder rhythm is not reset by
   * repeated reports, otherwise a flapping probe would silence the alert.
   */
  async raise(input: RaiseAlertInput): Promise<RaiseAlertResult> {
    const source = this.sources.require(input.source);
    if (!isAlertSeverity(input.severity)) {
      throw new BadRequestException(`Invalid alert severity: ${input.severity}`);
    }
    // Labels cross into the notification domain as routing labels (ADR-101).
    // A non-string value would slip past the host's `routing.` extraction and
    // only fail `notify()` downstream, dropping the whole delivery (R116-02).
    if (input.labels && Object.values(input.labels).some((value) => typeof value !== "string")) {
      throw new BadRequestException("Alert labels must map keys to string values.");
    }
    const now = new Date();
    const fingerprint = buildAlertFingerprint(input);
    const sourceState = await this.prisma.alertSource.findUnique({ where: { key: source.key } });
    const repeatMinutes = this.resolveRepeatMinutes(
      input.repeatIntervalMinutes,
      sourceState?.repeatMinutes,
      source.defaultRepeatMinutes,
    );
    const pausedUntil = sourceState?.notificationPausedUntil ?? null;
    // A disabled source records the alert but must not reach the wire.
    const enabled = sourceState?.enabled ?? true;

    let existing = await this.prisma.alert.findUnique({ where: { fingerprint } });
    let created: AlertRow | null = null;

    if (!existing) {
      try {
        created = await this.prisma.alert.create({
          data: {
            fingerprint,
            source: input.source,
            scopeId: input.scopeId ?? null,
            severity: input.severity,
            labels: (input.labels ?? {}) as Prisma.InputJsonValue,
            data: input.data === undefined ? Prisma.DbNull : (input.data as Prisma.InputJsonValue),
            state: "firing",
            repeatIntervalMinutes: repeatMinutes,
            nextNotificationAt: nextNotificationAt(pausedUntil, repeatMinutes, now),
            firstSeenAt: now,
          },
        });
      } catch (error) {
        // Two first reports of one fingerprint can race between the read and the
        // insert; the fingerprint unique index is the arbitration point and the
        // winner's row is the alert to advance (ADR-065 §3).
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === PG_UNIQUE_VIOLATION)) {
          throw error;
        }
        existing = await this.prisma.alert.findUnique({ where: { fingerprint } });
        if (!existing) {
          throw error;
        }
      }
    }

    if (created) {
      await this.deliver(created, 0, pausedUntil, now, { enabled });
      return { id: created.id, state: "firing", isNew: true };
    }

    const row = existing ?? (await this.prisma.alert.findUnique({ where: { fingerprint } }));
    if (!row) {
      throw new NotFoundException(`Alert disappeared while raising: ${fingerprint}`);
    }

    if (row.state === "resolved") {
      // A firing after a resolved cycle starts a new lifecycle: identity stays,
      // the counters, timestamps and rhythm restart.
      const reopened = await this.prisma.alert.update({
        where: { id: row.id },
        data: {
          state: "firing",
          severity: input.severity,
          scopeId: input.scopeId ?? null,
          labels: (input.labels ?? {}) as Prisma.InputJsonValue,
          data: input.data === undefined ? Prisma.DbNull : (input.data as Prisma.InputJsonValue),
          resolvedAt: null,
          occurrences: 1,
          reminderCount: 0,
          firstSeenAt: now,
          repeatIntervalMinutes: repeatMinutes,
          nextNotificationAt: nextNotificationAt(pausedUntil, repeatMinutes, now),
        },
      });
      await this.deliver(reopened, 0, pausedUntil, now, { enabled });
      return { id: reopened.id, state: "firing", isNew: true };
    }

    // Still firing: record the new sighting and keep the existing rhythm. The
    // severity stays that of the cycle so the resolved message is judged the
    // same way as the firing one.
    await this.prisma.alert.update({
      where: { id: row.id },
      data: {
        scopeId: input.scopeId ?? row.scopeId,
        labels: (input.labels ?? {}) as Prisma.InputJsonValue,
        data: input.data ? (input.data as Prisma.InputJsonValue) : undefined,
        occurrences: { increment: 1 },
      },
    });
    return { id: row.id, state: "firing", isNew: false };
  }

  /**
   * Close one alert lifecycle. A resolve without an alert is a late recovery:
   * it returns null and logs instead of creating a row, so a producer that
   * restarted cannot fabricate an alert (ADR-065 §3).
   */
  async resolve(input: ResolveAlertInput): Promise<{ id: string } | null> {
    const source = this.sources.require(input.source);
    const fingerprint = buildAlertFingerprint(input);
    const existing = await this.prisma.alert.findUnique({ where: { fingerprint } });
    if (!existing) {
      this.logger.warn(`Resolve arrived without an alert: ${fingerprint}`);
      return null;
    }
    if (existing.state === "resolved") {
      return { id: existing.id };
    }
    const now = new Date();
    const resolved = await this.prisma.alert.update({
      where: { id: existing.id },
      data: { state: "resolved", resolvedAt: input.resolvedAt ?? now, nextNotificationAt: null },
    });
    const sourceState = await this.prisma.alertSource.findUnique({ where: { key: source.key } });
    await this.deliver(resolved, resolved.reminderCount, sourceState?.notificationPausedUntil ?? null, now, {
      enabled: sourceState?.enabled ?? true,
    });
    return { id: resolved.id };
  }

  /**
   * Close one alert on an operator's behalf without claiming recovery
   * (R39-11). The reason and the actor go to the audit log and no recovery
   * notification is delivered: closing says "stop showing this", not "the
   * problem is gone". Idempotent — a resolved row is returned unchanged.
   */
  async close(input: { id: string; reason: string; actorId?: string }): Promise<AlertDto> {
    const row = await this.prisma.alert.findUnique({ where: { id: input.id } });
    if (!row) {
      throw new NotFoundException(`Alert not found: ${input.id}`);
    }
    return this.closeRow(row, input.reason, input.actorId);
  }

  /**
   * Close the lifecycle of one producer-owned key when its subject disappears
   * (R49-02), e.g. a url-check target is deleted while its alert is firing.
   * Producers call this instead of `resolve()`, whose recovery notification
   * would announce something that never happened.
   */
  async closeByKey(input: {
    source: string;
    alertKey: string;
    scopeId?: string;
    reason: string;
  }): Promise<{ id: string } | null> {
    this.sources.require(input.source);
    const fingerprint = buildAlertFingerprint(input);
    const row = await this.prisma.alert.findUnique({ where: { fingerprint } });
    if (!row) {
      return null;
    }
    const closed = await this.closeRow(row, input.reason);
    return { id: closed.id };
  }

  private async closeRow(row: AlertRow, reason: string, actorId?: string): Promise<AlertDto> {
    if (row.state === "resolved") {
      return toAlertDto(row);
    }
    const closed = await this.prisma.alert.update({
      where: { id: row.id },
      data: { state: "resolved", resolvedAt: new Date(), nextNotificationAt: null },
    });
    // The alert table has no reason column, and "who stopped showing this and
    // why" is the fact an operator needs after the fact (R39-11).
    void this.auditLog?.record("alert.closed", {
      actorType: actorId ? AuditActorType.USER : AuditActorType.SYSTEM,
      actorId: actorId ?? null,
      resourceType: "alert",
      resourceId: closed.id,
      detail: { source: closed.source, scopeId: closed.scopeId, reason },
    });
    return toAlertDto(closed);
  }

  /**
   * Send the reminders that are due now (ADR-065 §3). Idempotent and safe to
   * run concurrently: each row is claimed with a conditional update before the
   * port is called, so two scans never message the same reminder twice. The
   * module ships no scheduler; the host calls this from its own job runner.
   */
  async dispatchDueReminders(input: { now?: Date; limit?: number } = {}): Promise<{ dispatched: number }> {
    const now = input.now ?? new Date();
    const limit = Math.min(Math.max(input.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
    // Paused and disabled rows are excluded before the limit is applied. Skipping
    // them in the loop instead would let a whole page of suppressed rows starve
    // every other source.
    const suppressedSources = await this.prisma.alertSource.findMany({
      where: { OR: [{ enabled: false }, { notificationPausedUntil: { gt: now } }] },
      select: { key: true },
    });
    const suppressedKeys = suppressedSources.map((row) => row.key);
    const due = await this.prisma.alert.findMany({
      where: {
        state: "firing",
        nextNotificationAt: { lte: now },
        ...(suppressedKeys.length > 0 ? { source: { notIn: suppressedKeys } } : {}),
      },
      orderBy: { nextNotificationAt: "asc" },
      take: limit,
    });
    if (due.length === 0) {
      return { dispatched: 0 };
    }

    const sourceKeys = [...new Set(due.map((alert) => alert.source))];
    const sourceRows = await this.prisma.alertSource.findMany({ where: { key: { in: sourceKeys } } });
    const stateBySource = new Map(sourceRows.map((row) => [row.key, row]));

    let dispatched = 0;
    for (const alert of due) {
      const sourceState = stateBySource.get(alert.source);
      const pausedUntil = sourceState?.notificationPausedUntil ?? null;
      if (sourceState?.enabled === false || isNotificationPaused(pausedUntil, now)) {
        continue;
      }
      const claimed = await this.prisma.alert.updateMany({
        where: { id: alert.id, state: "firing", nextNotificationAt: { lte: now } },
        data: {
          lastNotificationAt: now,
          nextNotificationAt: new Date(now.getTime() + alert.repeatIntervalMinutes * 60_000),
          reminderCount: { increment: 1 },
        },
      });
      if (claimed.count === 0) {
        continue;
      }
      const delivered = await this.deliver(
        { ...alert, reminderCount: alert.reminderCount + 1 },
        alert.reminderCount + 1,
        pausedUntil,
        now,
        {
          skipPauseCheck: true,
          enabled: sourceState?.enabled ?? true,
        },
      );
      if (!delivered) {
        // A failed delivery must not consume the reminder (R47-02): give the
        // claim back and retry on a later scan. The row is re-armed at `now`
        // instead of its original due time so other overdue rows keep their
        // place in the queue. The count guard keeps a concurrent raise from
        // being overwritten.
        await this.prisma.alert.updateMany({
          where: { id: alert.id, reminderCount: alert.reminderCount + 1 },
          data: {
            lastNotificationAt: alert.lastNotificationAt,
            nextNotificationAt: now,
            reminderCount: { decrement: 1 },
          },
        });
        continue;
      }
      dispatched += 1;
    }
    return { dispatched };
  }

  // --- Reads ---------------------------------------------------------------

  /**
   * Bounded projection of the firing alerts of one source. A producer that
   * reconciles its own lifecycle (a successful run closes the failures it
   * owns) asks here instead of reading the alert table directly: the row shape
   * belongs to this module, and a direct scan is unbounded (R44-11). `labels`
   * are the producer's own data, so the caller may match its key there; the
   * module never interprets them.
   *
   * `alertKeys` narrows the projection to the lifecycles the caller already
   * knows about (R47-01). The filter is built with the same fingerprint
   * function `raise()` used, so it stays exact for long keys that are hashed
   * into the fingerprint column. Omit it only when the caller really has to
   * reconcile every firing alert of the source.
   */
  async listFiringAlerts(input: {
    source: string;
    scopeId?: string;
    alertKeys?: string[];
    limit?: number;
    /** Id of the last row of the previous page; drains a source in pages. */
    afterId?: string;
  }): Promise<FiringAlertRef[]> {
    const limit = Math.min(Math.max(input.limit ?? MAX_FIRING_ALERTS, 1), MAX_FIRING_ALERTS);
    const fingerprints = input.alertKeys?.map((alertKey) =>
      buildAlertFingerprint({ scopeId: input.scopeId, source: input.source, alertKey }),
    );
    if (fingerprints && fingerprints.length === 0) {
      return [];
    }
    const rows = await this.prisma.alert.findMany({
      where: {
        source: input.source,
        state: "firing",
        ...(fingerprints ? { fingerprint: { in: fingerprints } } : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: limit,
      ...(input.afterId ? { cursor: { id: input.afterId }, skip: 1 } : {}),
      select: { id: true, scopeId: true, labels: true },
    });
    return rows.map((row) => ({
      id: row.id,
      scopeId: row.scopeId,
      labels: (row.labels ?? {}) as Record<string, string>,
    }));
  }

  async list(query: ListAlertsRequestDto): Promise<ListAlertsResponseDto> {
    const limit = Math.min(Math.max(query.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
    const state = query.state && (ALERT_STATES as readonly string[]).includes(query.state) ? query.state : undefined;
    const where: Prisma.AlertWhereInput = {
      ...(state ? { state } : {}),
      ...(query.source ? { source: query.source } : {}),
      ...(query.scopeId ? { scopeId: query.scopeId } : {}),
    };
    const rows = await this.prisma.alert.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      records: page.map(toAlertDto),
      nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async get(id: string): Promise<AlertDto> {
    const row = await this.prisma.alert.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException(`Alert not found: ${id}`);
    }
    return toAlertDto(row);
  }

  // --- Source settings -----------------------------------------------------

  /**
   * Registered sources merged with their overrides. The registration is the
   * source of truth for names and defaults; the table only carries what an
   * operator changed.
   */
  async listSources(): Promise<AlertSourceDto[]> {
    const rows = await this.prisma.alertSource.findMany();
    const byKey = new Map(rows.map((row) => [row.key, row]));
    return this.sources.getAll().map((source) => this.toSourceDto(source, byKey.get(source.key) ?? null));
  }

  /**
   * Change one source's rhythm or pause window. `undefined` keeps the current
   * value, `null` clears it and falls back to the registration. A row with
   * nothing to store is deleted, so the table only ever holds real overrides.
   */
  async updateSource(key: string, input: UpdateAlertSourceDto): Promise<AlertSourceDto> {
    const source = this.sources.require(key);
    const existing = await this.prisma.alertSource.findUnique({ where: { key } });

    const repeatMinutes = input.repeatMinutes === undefined ? (existing?.repeatMinutes ?? null) : input.repeatMinutes;
    if (repeatMinutes !== null && (!Number.isInteger(repeatMinutes) || repeatMinutes <= 0)) {
      throw new BadRequestException(`Invalid repeatMinutes: ${repeatMinutes}. Must be a positive integer.`);
    }
    const pausedUntil =
      input.notificationPausedUntil === undefined
        ? (existing?.notificationPausedUntil ?? null)
        : input.notificationPausedUntil === null
          ? null
          : new Date(input.notificationPausedUntil);
    if (pausedUntil && Number.isNaN(pausedUntil.getTime())) {
      throw new BadRequestException("notificationPausedUntil must be a valid date.");
    }
    const enabled = input.enabled === undefined ? (existing?.enabled ?? true) : input.enabled;

    // A row is only worth keeping when it overrides something: a real rhythm, a
    // live pause, or a disabled source.
    if (enabled && repeatMinutes === null && pausedUntil === null) {
      await this.prisma.alertSource.deleteMany({ where: { key } });
      return this.toSourceDto(source, null);
    }

    const row = await this.prisma.alertSource.upsert({
      where: { key },
      create: { key, repeatMinutes, notificationPausedUntil: pausedUntil, enabled },
      update: { repeatMinutes, notificationPausedUntil: pausedUntil, enabled },
    });
    return this.toSourceDto(source, row);
  }

  // --- Internal ------------------------------------------------------------

  /** The operator-owned columns of one `AlertSource` row. */
  private toSourceDto(
    source: RegisteredAlertSource,
    row: { repeatMinutes: number | null; notificationPausedUntil: Date | null; enabled: boolean } | null,
  ): AlertSourceDto {
    return {
      key: source.key,
      displayName: source.displayName,
      defaultRepeatMinutes: source.defaultRepeatMinutes,
      definitions: source.definitions.map((definition) => ({
        key: definition.key,
        displayName: definition.displayName,
        repeatMinutes: definition.repeatMinutes,
      })),
      repeatMinutes: row?.repeatMinutes ?? null,
      effectiveRepeatMinutes: row?.repeatMinutes ?? source.defaultRepeatMinutes,
      notificationPausedUntil: row?.notificationPausedUntil ?? null,
      enabled: row?.enabled ?? true,
    };
  }

  /**
   * Hand one lifecycle event to the notification domain. The alert is already
   * persisted at this point, so a failing adapter is logged and never fails
   * the producer's call. Returns false only when the adapter itself failed: a
   * missing adapter is a wiring state, not a delivery failure, so the caller
   * consumes the reminder instead of retrying forever.
   */
  private async deliver(
    alert: AlertRow,
    reminderCount: number,
    pausedUntil: Date | null,
    now: Date,
    options: { skipPauseCheck?: boolean; enabled?: boolean } = {},
  ): Promise<boolean> {
    if (options.enabled === false) {
      return true;
    }
    if (!options.skipPauseCheck && isNotificationPaused(pausedUntil, now)) {
      return false;
    }
    if (!this.notificationPort) {
      this.logger.warn(`No alert notification adapter is bound; dropping ${alert.id} (${alert.state}).`);
      return true;
    }
    try {
      await this.notificationPort.notify({
        alertId: alert.id,
        // The row id outlives a reopen, so the lifecycle start is what tells the
        // notification domain that this is a new occurrence, not a replay.
        lifecycleStartedAt: alert.firstSeenAt,
        source: alert.source,
        scopeId: alert.scopeId ?? undefined,
        state: alert.state as AlertState,
        severity: alert.severity as AlertSeverity,
        labels: (alert.labels ?? {}) as Record<string, string>,
        data: (alert.data ?? null) as Record<string, unknown> | null,
        reminderCount,
      });
      return true;
    } catch (error) {
      this.logger.error(`Alert notification adapter failed for ${alert.id}: ${getErrorMessage(error)}`);
      return false;
    }
  }

  private resolveRepeatMinutes(
    requested: number | undefined,
    override: number | null | undefined,
    fallback: number,
  ): number {
    const minutes = requested ?? override ?? fallback;
    if (!Number.isInteger(minutes) || minutes <= 0) {
      throw new BadRequestException(`Invalid repeatIntervalMinutes: ${minutes}. Must be a positive integer.`);
    }
    return minutes;
  }
}
