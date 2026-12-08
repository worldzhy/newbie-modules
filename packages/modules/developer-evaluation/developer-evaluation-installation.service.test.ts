import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { DEVELOPER_EVALUATION_INSTALLATION_ONLINE_THRESHOLD_SECONDS } from "./developer-evaluation-installation.service";

/**
 * developer-evaluation agents report on the default cadence, so they keep the shared
 * 180s window (ADR-019). The window is owned here; the shared presence helper
 * must not be consulted for it (round 27, P2-3 moved this out of the security
 * package).
 */
const SERVICE_SOURCE = readFileSync(join(__dirname, "developer-evaluation-installation.service.ts"), "utf8");

test("developer-evaluation keeps the 180s default window", () => {
  assert.equal(DEVELOPER_EVALUATION_INSTALLATION_ONLINE_THRESHOLD_SECONDS, 180);
});

test("every developer-evaluation presence call site passes that window", () => {
  const compact = SERVICE_SOURCE.replace(/\s+/g, " ");
  assert.ok(
    compact.includes(
      "isInstallationOnline( installation.lastSeenAt, DEVELOPER_EVALUATION_INSTALLATION_ONLINE_THRESHOLD_SECONDS,",
    ),
  );
});
