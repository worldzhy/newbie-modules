import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readBudgetOverride, readScopeOverride, readWindow, requireWindow } from "./developer-evaluation-run-config";

const window = { key: "2026-11", start: "2026-10-31T16:00:00.000Z", end: "2026-11-30T16:00:00.000Z" };

describe("readWindow", () => {
  it("returns null when the key is absent", () => {
    assert.equal(readWindow(null), null);
    assert.equal(readWindow(undefined), null);
    assert.equal(readWindow({}), null);
    assert.equal(readWindow({ window: null }), null);
  });

  it("parses the immutable run window", () => {
    const parsed = readWindow({ window });
    assert.equal(parsed?.key, "2026-11");
    assert.equal(parsed?.start.toISOString(), window.start);
    assert.equal(parsed?.end.toISOString(), window.end);
  });

  it("fails fast on malformed or non-half-open windows", () => {
    assert.throws(() => readWindow({ window: "2026-11" }), /must be an object/);
    assert.throws(() => readWindow({ window: { ...window, key: " " } }), /window\.key/);
    assert.throws(() => readWindow({ window: { ...window, start: "bad" } }), /valid start < end/);
    assert.throws(() => readWindow({ window: { ...window, end: window.start } }), /valid start < end/);
  });
});

describe("requireWindow", () => {
  it("fails fast when the key is absent", () => {
    assert.throws(() => requireWindow(null), /is required/);
    assert.throws(() => requireWindow({}), /is required/);
  });
});

describe("readScopeOverride", () => {
  it("falls back to the feature default when absent", () => {
    assert.equal(readScopeOverride(null), undefined);
    assert.equal(readScopeOverride({}), undefined);
    assert.equal(readScopeOverride({ modelScope: null }), undefined);
  });

  it("returns the requested scope", () => {
    assert.equal(readScopeOverride({ modelScope: "kimi-k3" }), "kimi-k3");
  });

  it("fails fast on a present but invalid scope", () => {
    assert.throws(() => readScopeOverride({ modelScope: 7 }), /must be a non-empty string/);
    assert.throws(() => readScopeOverride({ modelScope: "" }), /must be a non-empty string/);
  });
});

describe("readBudgetOverride", () => {
  it("falls back to the phase defaults when absent", () => {
    assert.deepEqual(readBudgetOverride(null), {});
    assert.deepEqual(readBudgetOverride({}), {});
    assert.deepEqual(readBudgetOverride({ budget: null }), {});
  });

  it("overrides only the phases that are present", () => {
    assert.deepEqual(readBudgetOverride({ budget: { advocate: 1200 } }), { advocate: 1200 });
    assert.deepEqual(readBudgetOverride({ budget: { skeptic: null } }), {});
  });

  it("fails fast on a malformed budget object", () => {
    assert.throws(() => readBudgetOverride({ budget: "big" }), /must be an object/);
    assert.throws(() => readBudgetOverride({ budget: [1200] }), /must be an object/);
  });

  it("fails fast on present but invalid phase values", () => {
    assert.throws(() => readBudgetOverride({ budget: { advocate: "big" } }), /budget\.advocate/);
    assert.throws(() => readBudgetOverride({ budget: { skeptic: -1 } }), /budget\.skeptic/);
    assert.throws(() => readBudgetOverride({ budget: { synthesis: 0 } }), /budget\.synthesis/);
  });
});
