import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { ONLINE_THRESHOLD_SECONDS } from "./backend-monitor-installation.service";

/**
 * backend-monitor batches probes roughly once a minute, so it keeps the shared
 * 180s window defined in security/installation/installation-presence. The
 * window is owned here and passed explicitly to the shared presence helper at
 * every call site.
 */
const SERVICE_SOURCE = readFileSync(join(__dirname, "backend-monitor-installation.service.ts"), "utf8");

test("backend-monitor keeps the 180s default window", () => {
  assert.equal(ONLINE_THRESHOLD_SECONDS, 180);
});

test("every backend-monitor presence call site passes that window", () => {
  assert.ok(SERVICE_SOURCE.includes("isInstallationOnline(installation.lastSeenAt, ONLINE_THRESHOLD_SECONDS)"));
  assert.ok(SERVICE_SOURCE.includes("isInstallationOnline(row.lastSeenAt, ONLINE_THRESHOLD_SECONDS, now)"));
});
