import { test } from "node:test";
import assert from "node:assert/strict";
import { addCalendarMonths, expiryForTerm } from "./license-terms";

test("addCalendarMonths clamps to the last day of the target month", () => {
  assert.equal(addCalendarMonths(new Date("2026-01-31T10:20:30.000Z"), 1).toISOString(), "2026-02-28T10:20:30.000Z");
  assert.equal(addCalendarMonths(new Date("2028-01-31T10:20:30.000Z"), 1).toISOString(), "2028-02-29T10:20:30.000Z");
  assert.equal(addCalendarMonths(new Date("2026-11-30T00:00:00.000Z"), 3).toISOString(), "2027-02-28T00:00:00.000Z");
  assert.equal(addCalendarMonths(new Date("2026-03-31T00:00:00.000Z"), 12).toISOString(), "2027-03-31T00:00:00.000Z");
});

test("expiryForTerm stacks on a live license and restarts from now otherwise", () => {
  const now = new Date("2026-12-29T00:00:00.000Z");
  assert.equal(
    expiryForTerm("month", new Date("2027-01-15T00:00:00.000Z"), now).toISOString(),
    "2027-02-15T00:00:00.000Z",
  );
  assert.equal(
    expiryForTerm("quarter", new Date("2026-12-01T00:00:00.000Z"), now).toISOString(),
    "2027-03-29T00:00:00.000Z",
  );
  assert.equal(expiryForTerm("year", null, now).toISOString(), "2027-12-29T00:00:00.000Z");
});
