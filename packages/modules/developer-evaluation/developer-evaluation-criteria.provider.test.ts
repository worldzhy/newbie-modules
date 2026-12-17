import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DeveloperEvaluationCriteriaProvider } from "./developer-evaluation-criteria.provider";

const subject = { id: "subject-1", subjectType: "user", kind: "developer", subjectKey: "user-1", displayName: "Ada" };

describe("DeveloperEvaluationCriteriaProvider", () => {
  it("selects the latest published developer version deterministically", async () => {
    let query: Record<string, unknown> | undefined;
    const provider = new DeveloperEvaluationCriteriaProvider({
      evaluationRuleSetVersion: {
        findFirst: async (input: Record<string, unknown>) => {
          query = input;
          return { standardKey: "rubric", version: "v2" };
        },
      },
    } as never);
    assert.deepEqual(await provider.selectVersion(subject), { standardKey: "rubric", version: "v2" });
    assert.deepEqual(query, {
      where: { subjectKind: "developer", publishedAt: { not: null } },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    });
  });

  it("returns null when no developer Rubric is published", async () => {
    const provider = new DeveloperEvaluationCriteriaProvider({
      evaluationRuleSetVersion: { findFirst: async () => null },
    } as never);
    assert.equal(await provider.selectVersion(subject), null);
  });
});
