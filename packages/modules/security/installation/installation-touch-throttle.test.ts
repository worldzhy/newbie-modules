import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { InstallationTouchThrottle } from "./installation-touch-throttle";

describe("InstallationTouchThrottle", () => {
  it("retries a failed write immediately instead of suppressing it for the throttle window", async () => {
    const throttle = new InstallationTouchThrottle(60_000);
    let attempts = 0;

    await assert.rejects(
      throttle.runIfDue(
        "installation-a",
        async () => {
          attempts += 1;
          throw new Error("write failed");
        },
        100_000,
      ),
      /write failed/,
    );

    await throttle.runIfDue(
      "installation-a",
      async () => {
        attempts += 1;
      },
      100_001,
    );
    await throttle.runIfDue(
      "installation-a",
      async () => {
        attempts += 1;
      },
      100_002,
    );

    assert.equal(attempts, 2);
  });
});
