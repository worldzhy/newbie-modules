import { LICENSE_TERM_MONTHS, type LicenseTermValue } from "./license.constants";

/**
 * Adds calendar months in UTC, clamping to the last day of the target month
 * (`Jan 31 + 1 month` lands on `Feb 28/29`).
 */
export function addCalendarMonths(base: Date, months: number): Date {
  const result = new Date(base.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

/**
 * Expiry after applying a self-service term: an unexpired license stacks the
 * term on top of its current expiry, an expired or missing one starts at `now`.
 */
export function expiryForTerm(term: LicenseTermValue, currentExpiresAt: Date | null, now: Date): Date {
  const base = currentExpiresAt !== null && currentExpiresAt > now ? currentExpiresAt : now;
  return addCalendarMonths(base, LICENSE_TERM_MONTHS[term]);
}
