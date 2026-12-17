import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { DEVELOPER_EVALUATION_INSTALLATION_ONLINE_THRESHOLD_SECONDS } from "./developer-evaluation-installation.service";

/**
 * developer-evaluation agents report on the default cadence, so they keep the shared
 * 180s window (ADR-019). The window is owned here and passed explicitly to the
 * shared presence helper at every call site.
 */
const SERVICE_SOURCE = readFileSync(join(__dirname, "developer-evaluation-installation.service.ts"), "utf8");

test("developer-evaluation keeps the 180s default window", () => {
  assert.equal(DEVELOPER_EVALUATION_INSTALLATION_ONLINE_THRESHOLD_SECONDS, 180);
});

test("every developer-evaluation presence call site passes that window", () => {
  assert.ok(
    SERVICE_SOURCE.includes(
      "isInstallationOnline(installation.lastSeenAt, DEVELOPER_EVALUATION_INSTALLATION_ONLINE_THRESHOLD_SECONDS)",
    ),
  );
});
