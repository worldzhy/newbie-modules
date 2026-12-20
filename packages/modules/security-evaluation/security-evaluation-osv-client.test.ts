import assert from "node:assert/strict";
import { test } from "node:test";

import { SecurityEvaluationOsvClient } from "./judgment/dependency/security-evaluation-osv.client";

/**
 * Behavior-level tests for the OSV transport's failure classification
 * (ADR-091 D5): querybatch answers one result per query, so a short or
 * malformed answer names packages that were never judged. Counting them as
 * clean would let a run claim it examined material OSV never spoke about.
 */

function pkg(name: string, version: string) {
  return { name, version, dev: false };
}

async function withFetch(payload: unknown, run: (client: SecurityEvaluationOsvClient) => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => payload,
  })) as unknown as typeof fetch;
  try {
    await run(new SecurityEvaluationOsvClient());
  } finally {
    globalThis.fetch = original;
  }
}

test("a batch answer shorter than the query is a failed chunk, not a clean one", async () => {
  await withFetch({ results: [{ vulns: [{ id: "GHSA-aaaa-bbbb-cccc" }] }] }, async (client) => {
    const outcome = await client.queryPackages([pkg("lodash", "4.17.20"), pkg("left-pad", "1.3.0")]);

    assert.equal(outcome.vulnerabilitiesByPackageKey.size, 0);
    assert.deepEqual(outcome.failedPackageKeys, ["lodash@4.17.20", "left-pad@1.3.0"]);
    assert.match(outcome.failureNote ?? "", /1 result\(s\) for 2 queried package\(s\)/);
  });
});

test("a batch answer without a results array is a failed chunk", async () => {
  await withFetch({}, async (client) => {
    const outcome = await client.queryPackages([pkg("lodash", "4.17.20")]);

    assert.equal(outcome.vulnerabilitiesByPackageKey.size, 0);
    assert.deepEqual(outcome.failedPackageKeys, ["lodash@4.17.20"]);
    assert.match(outcome.failureNote ?? "", /no result array/);
  });
});

test("a result entry without vulns means no known vulnerabilities", async () => {
  await withFetch({ results: [{ vulns: [{ id: "GHSA-aaaa-bbbb-cccc" }] }, {}] }, async (client) => {
    const outcome = await client.queryPackages([pkg("lodash", "4.17.20"), pkg("left-pad", "1.3.0")]);

    assert.deepEqual([...outcome.vulnerabilitiesByPackageKey.keys()], ["lodash@4.17.20"]);
    assert.deepEqual(outcome.vulnerabilitiesByPackageKey.get("lodash@4.17.20"), [{ id: "GHSA-aaaa-bbbb-cccc" }]);
    assert.deepEqual(outcome.failedPackageKeys, []);
    assert.equal(outcome.failureNote, undefined);
  });
});
