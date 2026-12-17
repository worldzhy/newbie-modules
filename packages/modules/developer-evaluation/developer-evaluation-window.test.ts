import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { previousCompleteWindow } from "./developer-evaluation-window";

const iso = (value: Date) => value.toISOString();

describe("previousCompleteWindow", () => {
  it("uses the previous Monday-to-Monday ISO week in Asia/Shanghai", () => {
    const window = previousCompleteWindow("WEEKLY", new Date("2026-12-08T02:00:00.000Z"));
    assert.equal(window.key, "2026-W49");
    assert.equal(iso(window.start), "2026-11-29T16:00:00.000Z");
    assert.equal(iso(window.end), "2026-12-06T16:00:00.000Z");
  });

  it("handles ISO week years that differ from the calendar year", () => {
    const window = previousCompleteWindow("WEEKLY", new Date("2027-01-01T02:00:00.000Z"));
    assert.equal(window.key, "2026-W52");
    assert.equal(iso(window.start), "2026-12-20T16:00:00.000Z");
    assert.equal(iso(window.end), "2026-12-27T16:00:00.000Z");
  });

  it("uses the previous calendar month across a year boundary", () => {
    const window = previousCompleteWindow("MONTHLY", new Date("2027-01-01T02:00:00.000Z"));
    assert.equal(window.key, "2026-12");
    assert.equal(iso(window.start), "2026-11-30T16:00:00.000Z");
    assert.equal(iso(window.end), "2026-12-31T16:00:00.000Z");
  });

  it("includes a leap day in the previous February", () => {
    const window = previousCompleteWindow("MONTHLY", new Date("2028-03-01T02:00:00.000Z"));
    assert.equal(window.key, "2028-02");
    assert.equal(iso(window.start), "2028-01-31T16:00:00.000Z");
    assert.equal(iso(window.end), "2028-02-29T16:00:00.000Z");
  });

  it("uses the previous natural quarter across a year boundary", () => {
    const window = previousCompleteWindow("QUARTERLY", new Date("2027-01-01T02:00:00.000Z"));
    assert.equal(window.key, "2026-Q4");
    assert.equal(iso(window.start), "2026-09-30T16:00:00.000Z");
    assert.equal(iso(window.end), "2026-12-31T16:00:00.000Z");
  });

  it("excludes the still-running window even just after a boundary", () => {
    const window = previousCompleteWindow("MONTHLY", new Date("2026-11-30T16:00:00.001Z"));
    assert.equal(window.key, "2026-11");
    assert.equal(iso(window.end), "2026-11-30T16:00:00.000Z");
  });
});
