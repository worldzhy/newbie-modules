import type { DeveloperEvaluationCadence } from "@generated/prisma/client";

const DAY_MS = 24 * 60 * 60 * 1000;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface DeveloperEvaluationWindow {
  key: string;
  start: Date;
  end: Date;
}

/** Return the most recently completed full Asia/Shanghai calendar window. */
export function previousCompleteWindow(
  cadence: DeveloperEvaluationCadence,
  now = new Date(),
): DeveloperEvaluationWindow {
  const localNow = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const year = localNow.getUTCFullYear();
  const month = localNow.getUTCMonth();
  const localToday = Date.UTC(year, month, localNow.getUTCDate());

  if (cadence === "WEEKLY") {
    const daysSinceMonday = (localNow.getUTCDay() + 6) % 7;
    const endLocal = localToday - daysSinceMonday * DAY_MS;
    const startLocal = endLocal - 7 * DAY_MS;
    return { key: isoWeekKey(startLocal), start: fromLocal(startLocal), end: fromLocal(endLocal) };
  }

  if (cadence === "MONTHLY") {
    const startLocal = Date.UTC(year, month - 1, 1);
    const endLocal = Date.UTC(year, month, 1);
    return { key: monthKey(startLocal), start: fromLocal(startLocal), end: fromLocal(endLocal) };
  }

  const currentQuarterMonth = Math.floor(month / 3) * 3;
  const startLocal = Date.UTC(year, currentQuarterMonth - 3, 1);
  const endLocal = Date.UTC(year, currentQuarterMonth, 1);
  const startDate = new Date(startLocal);
  return {
    key: `${startDate.getUTCFullYear()}-Q${Math.floor(startDate.getUTCMonth() / 3) + 1}`,
    start: fromLocal(startLocal),
    end: fromLocal(endLocal),
  };
}

function fromLocal(localTimestamp: number): Date {
  return new Date(localTimestamp - SHANGHAI_OFFSET_MS);
}

function monthKey(localTimestamp: number): string {
  const date = new Date(localTimestamp);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function isoWeekKey(mondayLocalTimestamp: number): string {
  const thursday = mondayLocalTimestamp + 3 * DAY_MS;
  const isoYear = new Date(thursday).getUTCFullYear();
  const january4 = Date.UTC(isoYear, 0, 4);
  const january4Day = new Date(january4).getUTCDay();
  const firstThursday = january4 + (3 - ((january4Day + 6) % 7)) * DAY_MS;
  const week = Math.floor((thursday - firstThursday) / (7 * DAY_MS)) + 1;
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}
