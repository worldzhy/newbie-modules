import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { ONLINE_THRESHOLD_SECONDS } from "./installation.service";

/**
 * module-hub installations report on the default cadence, so they keep the
 * shared 180s window (ADR-019). The window is owned here and passed explicitly
 * to the shared presence helper at every call site. Since ADR-078 presence is
 * read from the shared `Installation` row's `lastSeenAt`.
 */
const SERVICE_SOURCE = readFileSync(join(__dirname, "installation.service.ts"), "utf8");

test("module-hub keeps the 180s default window", () => {
  assert.equal(ONLINE_THRESHOLD_SECONDS, 180);
});

test("every module-hub presence call site passes that window", () => {
  assert.ok(SERVICE_SOURCE.includes("isInstallationOnline(installation.lastSeenAt, ONLINE_THRESHOLD_SECONDS)"));
  assert.ok(SERVICE_SOURCE.includes("isInstallationOnline(row.lastSeenAt, ONLINE_THRESHOLD_SECONDS, now)"));
});
