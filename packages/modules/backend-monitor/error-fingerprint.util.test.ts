import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { computeErrorFingerprint } from "./error-fingerprint.util";

const BUSINESS_STACK = [
  "Error: boom 123",
  "    at handler (/app/src/routes/users.ts:42:17)",
  "    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
].join("\n");

describe("computeErrorFingerprint", () => {
  it("groups equivalent errors across numeric noise and line positions", () => {
    const first = computeErrorFingerprint("TypeError", "Cannot read 42 of undefined", BUSINESS_STACK);
    const second = computeErrorFingerprint(
      "TypeError",
      "Cannot   read 7 of undefined",
      "Error: other\n    at handler (/app/src/routes/users.ts:99:3)\n    at node:internal/x (node:internal/x:1:1)",
    );

    assert.equal(first, second);
    assert.match(first, /^[0-9a-f]{16}$/);
  });

  it("skips runtime and framework frames to fingerprint the first business frame", () => {
    const stack = [
      "Error: boom",
      "    at Object.<anonymous> (node:internal/modules/cjs/loader:1105:14)",
      "    at Module.load (/app/node_modules/express/lib/router/index.js:47:12)",
      "    at handle (/app/src/orders/service.ts:12:9)",
    ].join("\n");
    const withBusinessFrame = computeErrorFingerprint("Error", "boom", stack);
    const withoutBusinessFrame = computeErrorFingerprint(
      "Error",
      "boom",
      "Error: boom\n    at x (node:internal/a:1:1)",
    );

    assert.notEqual(withBusinessFrame, withoutBusinessFrame);
  });

  it("separates different error types and messages", () => {
    assert.notEqual(
      computeErrorFingerprint("TypeError", "boom", BUSINESS_STACK),
      computeErrorFingerprint("RangeError", "boom", BUSINESS_STACK),
    );
    assert.notEqual(
      computeErrorFingerprint("TypeError", "boom", BUSINESS_STACK),
      computeErrorFingerprint("TypeError", "bang", BUSINESS_STACK),
    );
  });

  it("handles a missing stack", () => {
    assert.equal(computeErrorFingerprint("Error", "boom"), computeErrorFingerprint("Error", "boom", undefined));
  });
});
