import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAssetVerificationFailureUpdate,
  buildAssetVerificationSuccessUpdate,
  parseEvaluationTargetPaths,
  resolveAssetVerificationStatusForSubmission,
} from "./evaluation-asset-verification";

const NOW = new Date("2026-12-09T00:00:00.000Z");

test("verification success preserves the first verification time and resets failures", () => {
  const firstVerifiedAt = new Date("2026-12-01T00:00:00.000Z");
  assert.deepEqual(
    buildAssetVerificationSuccessUpdate({ method: "DnsTxt", now: NOW, previousVerifiedAt: firstVerifiedAt }),
    {
      verificationStatus: "VERIFIED",
      verificationMethod: "DnsTxt",
      verifiedAt: firstVerifiedAt,
      lastVerifiedAt: NOW,
      verificationFailureCount: 0,
    },
  );
  assert.equal(
    buildAssetVerificationSuccessUpdate({ method: "DnsTxt", now: NOW, previousVerifiedAt: null }).verifiedAt,
    NOW,
  );
});

test("verification failure preserves the current status below the threshold and drops at the threshold", () => {
  assert.deepEqual(
    buildAssetVerificationFailureUpdate({ previousFailureCount: 1, currentStatus: "VERIFIED", failureThreshold: 3 }),
    { verificationFailureCount: 2, verificationStatus: "VERIFIED" },
  );
  assert.deepEqual(
    buildAssetVerificationFailureUpdate({ previousFailureCount: 2, currentStatus: "VERIFIED", failureThreshold: 3 }),
    { verificationFailureCount: 3, verificationStatus: "FAILED" },
  );
});

test("submission re-verifies only due rows and keeps the last known status on probe errors", async () => {
  let checks = 0;
  const fresh = await resolveAssetVerificationStatusForSubmission(
    { lastVerifiedAt: NOW, verificationStatus: "VERIFIED" },
    1000,
    async () => {
      checks += 1;
      return { status: "FAILED" };
    },
    NOW,
  );
  assert.equal(fresh, "VERIFIED");
  assert.equal(checks, 0);

  const checked = await resolveAssetVerificationStatusForSubmission(
    { lastVerifiedAt: null, verificationStatus: "VERIFIED" },
    1000,
    async () => ({ status: "FAILED" }),
    NOW,
  );
  assert.equal(checked, "FAILED");

  const failedProbe = await resolveAssetVerificationStatusForSubmission(
    { lastVerifiedAt: null, verificationStatus: "VERIFIED" },
    1000,
    async () => {
      throw new Error("probe unavailable");
    },
    NOW,
  );
  assert.equal(failedProbe, "VERIFIED");
});

test("target paths preserve every string value and reject non-object containers", () => {
  assert.deepEqual(parseEvaluationTargetPaths({ allowed: "/health", empty: "", ignored: 1 }), {
    allowed: "/health",
    empty: "",
  });
  assert.deepEqual(parseEvaluationTargetPaths(null), {});
  assert.deepEqual(parseEvaluationTargetPaths(["/health"]), {});
});
