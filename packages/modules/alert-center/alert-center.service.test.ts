import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@generated/prisma/client";
import { AlertCenterService } from "./alert-center.service";
import { AlertSourceRegistryService } from "./alert-source-registry.service";
import { buildAlertFingerprint } from "./alert-center.constants";

type Row = Record<string, any>;

/** Identity of the single alert the behavior tests drive, as stored in the map. */
const SITE_1 = buildAlertFingerprint({ source: "url-check", alertKey: "site-1" });

function newHarness(options: { pausedUntil?: Date | null; enabled?: boolean } = {}) {
  const alerts = new Map<string, Row>();
  const sourceRows = new Map<string, Row>();
  if (options.pausedUntil !== undefined || options.enabled !== undefined) {
    sourceRows.set("url-check", {
      key: "url-check",
      repeatMinutes: null,
      notificationPausedUntil: options.pausedUntil ?? null,
      enabled: options.enabled ?? true,
    });
  }
  const events: Row[] = [];

  const findAlert = (where: Row): Row | null => {
    if (where.fingerprint) {
      return alerts.get(where.fingerprint) ?? null;
    }
    return [...alerts.values()].find((row) => row.id === where.id) ?? null;
  };

  const prisma = {
    alert: {
      findUnique: async ({ where }: any) => findAlert(where),
      create: async ({ data }: any) => {
        const row: Row = {
          id: `alert-${alerts.size + 1}`,
          firstSeenAt: data.firstSeenAt ?? new Date(),
          lastSeenAt: new Date(),
          reminderCount: 0,
          occurrences: 1,
          resolvedAt: null,
          createdAt: new Date(),
          ...data,
        };
        alerts.set(data.fingerprint, row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const row = findAlert(where)!;
        const occurrences =
          data.occurrences && typeof data.occurrences === "object"
            ? row.occurrences + data.occurrences.increment
            : (data.occurrences ?? row.occurrences);
        Object.assign(row, data, { occurrences });
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        const row = [...alerts.values()].find(
          (candidate) =>
            candidate.id === where.id &&
            (where.state === undefined || candidate.state === where.state) &&
            (where.nextNotificationAt === undefined || candidate.nextNotificationAt <= where.nextNotificationAt.lte) &&
            (where.reminderCount === undefined || candidate.reminderCount === where.reminderCount),
        );
        if (!row) {
          return { count: 0 };
        }
        const reminderCount =
          data.reminderCount && typeof data.reminderCount === "object"
            ? row.reminderCount + (data.reminderCount.increment ?? 0) - (data.reminderCount.decrement ?? 0)
            : (data.reminderCount ?? row.reminderCount);
        Object.assign(row, data, { reminderCount });
        return { count: 1 };
      },
      findMany: async ({ where }: any) => {
        const excluded: string[] = where.source?.notIn ?? [];
        return (
          [...alerts.values()]
            .filter((row) => row.state === where.state && row.nextNotificationAt <= where.nextNotificationAt.lte)
            .filter((row) => !excluded.includes(row.source))
            // Real Prisma returns snapshots, so the reminder dispatch must not see
            // the claim's own mutation through a shared reference.
            .map((row) => ({ ...row }))
            .sort((a, b) => a.nextNotificationAt.getTime() - b.nextNotificationAt.getTime())
        );
      },
    },
    alertSource: {
      findUnique: async ({ where }: any) => sourceRows.get(where.key) ?? null,
      findMany: async ({ where }: any = {}) => {
        let rows = [...sourceRows.values()];
        if (where?.key?.in) {
          rows = rows.filter((row) => where.key.in.includes(row.key));
        }
        if (where?.OR) {
          rows = rows.filter((row) =>
            where.OR.some(
              (clause: Row) =>
                (clause.enabled === false && row.enabled === false) ||
                (clause.notificationPausedUntil?.gt &&
                  row.notificationPausedUntil &&
                  row.notificationPausedUntil > clause.notificationPausedUntil.gt),
            ),
          );
        }
        return rows;
      },
      upsert: async ({ where, create, update }: any) => {
        const existing = sourceRows.get(where.key);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { ...create };
        sourceRows.set(where.key, row);
        return row;
      },
      deleteMany: async ({ where }: any) => {
        sourceRows.delete(where.key);
        return { count: 1 };
      },
    },
  };

  const registry = new AlertSourceRegistryService();
  registry.register({ key: "url-check", displayName: "URL check", defaultRepeatMinutes: 30 });

  const service = new AlertCenterService(prisma as never, registry, {
    notify: async (event) => {
      events.push(event);
    },
  });

  return { service, prisma, registry, alerts, sourceRows, events };
}

test("raise opens a firing alert and sends the first notification", async () => {
  const { service, events } = newHarness();
  const result = await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });

  assert.equal(result.state, "firing");
  assert.equal(result.isNew, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].state, "firing");
  assert.equal(events[0].reminderCount, 0);
  assert.equal(events[0].severity, "high");
});

test("raise rejects an unregistered source", async () => {
  const { service } = newHarness();
  await assert.rejects(service.raise({ source: "typo-source", alertKey: "a", severity: "high" }), BadRequestException);
});

test("raise rejects a severity outside the fixed vocabulary", async () => {
  const { service } = newHarness();
  await assert.rejects(
    service.raise({ source: "url-check", alertKey: "a", severity: "urgent" as never }),
    BadRequestException,
  );
});

test("raise rejects labels whose values are not strings", async () => {
  const { service, events } = newHarness();
  await assert.rejects(
    service.raise({
      source: "url-check",
      alertKey: "a",
      severity: "high",
      labels: { "routing.count": 5 as never },
    }),
    BadRequestException,
  );
  assert.equal(events.length, 0);
});

test("a repeated raise advances occurrences without notifying or resetting the rhythm", async () => {
  const { service, alerts, events } = newHarness();
  const first = await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });
  const dueAt = alerts.get(SITE_1)!.nextNotificationAt;

  const second = await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });

  assert.equal(second.isNew, false);
  assert.equal(second.id, first.id);
  assert.equal(alerts.get(SITE_1)!.occurrences, 2);
  assert.equal(alerts.get(SITE_1)!.nextNotificationAt, dueAt);
  assert.equal(events.length, 1);
});

test("raise after resolve reopens the lifecycle and notifies again", async () => {
  const { service, alerts, events } = newHarness();
  await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });
  await service.resolve({ source: "url-check", alertKey: "site-1" });
  const firstLifecycle = (alerts.get(SITE_1)!.firstSeenAt as Date).getTime();

  // A reopen must advance the lifecycle start: it is the occurrence dimension
  // of the delivery identity, so a stale value would make the notification
  // domain treat this firing as a replay of the first cycle (ADR-065 §3).
  await new Promise((resolve) => setTimeout(resolve, 5));
  const reopened = await service.raise({ source: "url-check", alertKey: "site-1", severity: "critical" });

  assert.equal(reopened.isNew, true);
  assert.equal(alerts.get(SITE_1)!.state, "firing");
  assert.equal(alerts.get(SITE_1)!.occurrences, 1);
  assert.equal(alerts.get(SITE_1)!.resolvedAt, null);
  assert.equal(events.length, 3);
  assert.equal(events[2].severity, "critical");
  assert.equal((events[0].lifecycleStartedAt as Date).getTime(), firstLifecycle);
  assert.equal((events[1].lifecycleStartedAt as Date).getTime(), firstLifecycle);
  assert.equal((events[2].lifecycleStartedAt as Date).getTime(), (alerts.get(SITE_1)!.firstSeenAt as Date).getTime());
  assert.notEqual((events[2].lifecycleStartedAt as Date).getTime(), firstLifecycle);
});

test("resolve closes a firing alert and clears the next reminder", async () => {
  const { service, alerts, events } = newHarness();
  await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });

  const resolved = await service.resolve({ source: "url-check", alertKey: "site-1" });

  assert.ok(resolved);
  assert.equal(alerts.get(SITE_1)!.state, "resolved");
  assert.equal(alerts.get(SITE_1)!.nextNotificationAt, null);
  assert.equal(events[events.length - 1].state, "resolved");
});

test("resolve without an alert returns null and notifies nobody", async () => {
  const { service, events } = newHarness();
  assert.equal(await service.resolve({ source: "url-check", alertKey: "never-raised" }), null);
  assert.equal(events.length, 0);
});

test("resolve is idempotent on an already resolved alert", async () => {
  const { service, alerts, events } = newHarness();
  await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });
  await service.resolve({ source: "url-check", alertKey: "site-1" });
  const resolvedAt = alerts.get(SITE_1)!.resolvedAt;

  await service.resolve({ source: "url-check", alertKey: "site-1" });

  assert.equal(alerts.get(SITE_1)!.resolvedAt, resolvedAt);
  assert.equal(events.length, 2);
});

test("a paused source records the alert but keeps it off the wire", async () => {
  const pausedUntil = new Date(Date.now() + 60 * 60_000);
  const { service, alerts, events } = newHarness({ pausedUntil });

  await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });

  assert.equal(events.length, 0);
  const dueAt = alerts.get(SITE_1)!.nextNotificationAt as Date;
  // The first reminder lands after the pause, not inside it.
  assert.ok(dueAt > pausedUntil);
});

test("a disabled source records the alert but keeps it off the wire", async () => {
  const { service, alerts, events } = newHarness({ enabled: false });

  const result = await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });

  assert.equal(result.state, "firing");
  assert.ok(alerts.get(SITE_1));
  assert.equal(events.length, 0);
});

test("dispatchDueReminders skips a disabled source", async () => {
  const { service, alerts, events } = newHarness({ enabled: false });
  await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });
  alerts.get(SITE_1)!.nextNotificationAt = new Date(Date.now() - 1000);

  const result = await service.dispatchDueReminders();

  assert.equal(result.dispatched, 0);
  assert.equal(events.length, 0);
});

test("updateSource persists a disabled source and deletes the row when re-enabled alone", async () => {
  const { service, sourceRows } = newHarness();

  const disabled = await service.updateSource("url-check", { enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(sourceRows.get("url-check")?.enabled, false);
  assert.equal((await service.listSources())[0].enabled, false);

  const reenabled = await service.updateSource("url-check", { enabled: true });
  assert.equal(reenabled.enabled, true);
  assert.equal(sourceRows.has("url-check"), false);
});

test("dispatchDueReminders sends one reminder, advances the rhythm and counts it", async () => {
  const { service, alerts, events } = newHarness();
  await service.raise({ source: "url-check", alertKey: "site-1", severity: "high", repeatIntervalMinutes: 5 });
  const row = alerts.get(SITE_1)!;
  row.nextNotificationAt = new Date(Date.now() - 1000);

  const result = await service.dispatchDueReminders();

  assert.equal(result.dispatched, 1);
  assert.equal(row.reminderCount, 1);
  assert.ok(row.nextNotificationAt > new Date());
  assert.equal(events[events.length - 1].reminderCount, 1);
  assert.equal(events[events.length - 1].state, "firing");
});

test("dispatchDueReminders skips a source that is paused", async () => {
  const pausedUntil = new Date(Date.now() + 60 * 60_000);
  const { service, alerts, events } = newHarness({ pausedUntil });
  await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });
  alerts.get(SITE_1)!.nextNotificationAt = new Date(Date.now() - 1000);

  const result = await service.dispatchDueReminders();

  assert.equal(result.dispatched, 0);
  assert.equal(events.length, 0);
});

test("dispatchDueReminders does not let paused rows starve an unpaused source", async () => {
  const pausedUntil = new Date(Date.now() + 60 * 60_000);
  const { service, alerts, events } = newHarness({ pausedUntil });
  const dueAt = new Date(Date.now() - 1000);
  const row = (id: string, source: string): Row => ({
    id,
    fingerprint: id,
    source,
    scopeId: null,
    severity: "high",
    labels: {},
    data: null,
    state: "firing",
    repeatIntervalMinutes: 5,
    reminderCount: 0,
    occurrences: 1,
    firstSeenAt: dueAt,
    lastSeenAt: dueAt,
    createdAt: dueAt,
    resolvedAt: null,
    nextNotificationAt: dueAt,
    lastNotificationAt: null,
  });
  // A full page of paused rows older than the only unpaused one.
  for (let index = 0; index < 50; index += 1) {
    alerts.set(`paused-${index}`, row(`paused-${index}`, "url-check"));
  }
  alerts.set("live-1", row("live-1", "heartbeat"));

  const result = await service.dispatchDueReminders({ limit: 50 });

  assert.equal(result.dispatched, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].source, "heartbeat");
});

test("close resolves a firing alert without claiming recovery", async () => {
  const { service, alerts, events } = newHarness();
  const raised = await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });
  const row = alerts.get(SITE_1)!;

  const closed = await service.close({ id: raised.id, reason: "target removed" });

  assert.equal(closed.state, "resolved");
  assert.ok(row.resolvedAt instanceof Date);
  assert.equal(row.nextNotificationAt, null);
  // Closing says "stop showing this", not "it recovered": no notification (R39-11).
  assert.equal(events.length, 1);
});

test("closeByKey closes the lifecycle a producer can no longer resolve", async () => {
  const { service, alerts } = newHarness();
  await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });

  const closed = await service.closeByKey({ source: "url-check", alertKey: "site-1", reason: "target deleted" });

  assert.deepEqual(closed, { id: alerts.get(SITE_1)!.id });
  assert.equal(alerts.get(SITE_1)!.state, "resolved");
});

test("closeByKey is a no-op when the key never fired", async () => {
  const { service } = newHarness();

  assert.equal(await service.closeByKey({ source: "url-check", alertKey: "never-fired", reason: "deleted" }), null);
});

test("listFiringAlerts pages with a keyset cursor so later rows converge too", async () => {
  const captured: { args?: Row } = {};
  const prisma = {
    alert: {
      findMany: async (args: Row) => {
        captured.args = args;
        return [];
      },
    },
  };
  const service = new AlertCenterService(prisma as never, {} as never);

  await service.listFiringAlerts({ source: "security-evaluation", afterId: "a500" });

  assert.deepEqual(captured.args!.cursor, { id: "a500" });
  assert.equal(captured.args!.skip, 1);
  // The cursor needs the same total order the page was read in, or the next
  // page could repeat or skip rows (R49-05).
  assert.deepEqual(captured.args!.orderBy, [{ createdAt: "asc" }, { id: "asc" }]);
});

test("two concurrent first raises settle on the winner row", async () => {
  const { service, prisma, alerts, events } = newHarness();
  let firstCall = true;
  prisma.alert.create = (async (args: any) => {
    if (firstCall) {
      firstCall = false;
      // The other writer committed first: this insert loses the unique race.
      alerts.set(args.data.fingerprint, {
        id: "alert-winner",
        state: "firing",
        reminderCount: 0,
        occurrences: 1,
        lastSeenAt: new Date(),
        firstSeenAt: new Date(),
        resolvedAt: null,
        createdAt: new Date(),
        ...args.data,
      });
      throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
        meta: { target: ["fingerprint"] },
      });
    }
    throw new Error("unreachable");
  }) as never;

  const result = await service.raise({ source: "url-check", alertKey: "site-1", severity: "high" });

  assert.equal(result.id, "alert-winner");
  assert.equal(result.isNew, false);
  assert.equal(events.length, 0);
});

test("listFiringAlerts caps the projection and exposes only the stable fields", async () => {
  const captured: { args?: Row } = {};
  const prisma = {
    alert: {
      findMany: async (args: Row) => {
        captured.args = args;
        return [{ id: "a1", scopeId: "p1", labels: { standardKey: "k" } }];
      },
    },
  };
  const service = new AlertCenterService(prisma as never, {} as never);

  const rows = await service.listFiringAlerts({ source: "security-evaluation", limit: 5_000 });

  // A caller-supplied limit can never widen the bound (R44-11).
  assert.equal(captured.args!.take, 500);
  assert.deepEqual(captured.args!.where, { source: "security-evaluation", state: "firing" });
  assert.deepEqual(rows, [{ id: "a1", scopeId: "p1", labels: { standardKey: "k" } }]);
});

test("dispatchDueReminders gives the reminder back when the adapter throws", async () => {
  const { service, alerts } = newHarness();
  await service.raise({ source: "url-check", alertKey: "site-1", severity: "high", repeatIntervalMinutes: 5 });
  const row = alerts.get(SITE_1)!;
  row.nextNotificationAt = new Date(Date.now() - 1000);
  const lastNotificationBefore = row.lastNotificationAt;
  (service as unknown as { notificationPort: { notify: () => Promise<void> } }).notificationPort = {
    notify: async () => {
      throw new Error("chat adapter is down");
    },
  };

  const result = await service.dispatchDueReminders();

  // A failed delivery must not consume the reminder nor be counted (R47-02).
  assert.equal(result.dispatched, 0);
  assert.equal(row.reminderCount, 0);
  // The claim is rolled back and re-armed for a later scan, not one interval ahead.
  assert.ok(row.nextNotificationAt.getTime() <= Date.now());
  assert.equal(row.lastNotificationAt, lastNotificationBefore);
});

test("listFiringAlerts normalises a null label payload", async () => {
  const prisma = { alert: { findMany: async () => [{ id: "a1", scopeId: null, labels: null }] } };
  const service = new AlertCenterService(prisma as never, {} as never);

  assert.deepEqual(await service.listFiringAlerts({ source: "security-evaluation" }), [
    { id: "a1", scopeId: null, labels: {} },
  ]);
});

test("listFiringAlerts narrows by exact fingerprints when the caller knows its keys", async () => {
  const captured: { args?: Row } = {};
  const prisma = {
    alert: {
      findMany: async (args: Row) => {
        captured.args = args;
        return [];
      },
    },
  };
  const service = new AlertCenterService(prisma as never, {} as never);

  await service.listFiringAlerts({ source: "job-scheduler", alertKeys: ["alert.dispatch-reminders"] });

  // The filter reuses the raise() fingerprint, so a producer never has to
  // scan its whole source to find one lifecycle (R47-01).
  assert.deepEqual(captured.args!.where, {
    source: "job-scheduler",
    state: "firing",
    fingerprint: {
      in: [buildAlertFingerprint({ source: "job-scheduler", alertKey: "alert.dispatch-reminders" })],
    },
  });
});

test("listSources surfaces every declared definition of a multi-family source", async () => {
  const { service, registry, sourceRows } = newHarness();
  registry.register({
    key: "security-evaluation",
    displayName: "Security Evaluation",
    defaultRepeatMinutes: 1440,
    definitions: [
      { key: "run-failure", displayName: "Evaluation run failed" },
      { key: "risk-spike", displayName: "Risk spike", repeatMinutes: 1440 },
    ],
  });
  sourceRows.set("security-evaluation", {
    key: "security-evaluation",
    repeatMinutes: 15,
    notificationPausedUntil: null,
  });

  const sources = await service.listSources();
  const source = sources.find((entry) => entry.key === "security-evaluation")!;

  // The pinned rhythm travels with the definition: an operator sees that the
  // source override does not govern it.
  assert.deepEqual(source.definitions, [
    { key: "run-failure", displayName: "Evaluation run failed", repeatMinutes: null },
    { key: "risk-spike", displayName: "Risk spike", repeatMinutes: 1440 },
  ]);
  assert.equal(source.effectiveRepeatMinutes, 15);
});
