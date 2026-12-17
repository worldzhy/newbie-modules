import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DeveloperEvaluationEvidenceProvider } from "./developer-evaluation-evidence.provider";

const runConfig = {
  window: { key: "2026-11", start: "2026-10-31T16:00:00.000Z", end: "2026-11-30T16:00:00.000Z" },
};

describe("DeveloperEvaluationEvidenceProvider window filtering", () => {
  it("queries sessions and documents by the immutable half-open Run window", async () => {
    const calls: Record<string, unknown> = {};
    const prisma = {
      developerEvaluationWorkspace: { findMany: async () => [] },
      developerEvaluationSession: {
        findMany: async (input: unknown) => {
          calls.sessions = input;
          return [];
        },
      },
      developerEvaluationDeclaredDocument: {
        findMany: async (input: unknown) => {
          calls.documents = input;
          return [];
        },
      },
      developerEvaluationHomeGround: {
        findUnique: async (input: unknown) => {
          calls.homeGround = input;
          return null;
        },
      },
    };
    const provider = new DeveloperEvaluationEvidenceProvider(prisma as never, {} as never);
    const collected = await provider.collect({ subjectKey: "user-1" } as never, {} as never, runConfig);
    assert.deepEqual(calls.sessions, {
      where: {
        developerId: "user-1",
        startedAt: { gte: new Date(runConfig.window.start), lt: new Date(runConfig.window.end) },
      },
      orderBy: { startedAt: "asc" },
    });
    assert.deepEqual((calls.documents as { where: Record<string, unknown> }).where, {
      developerId: "user-1",
      capturedAt: { gte: new Date(runConfig.window.start), lt: new Date(runConfig.window.end) },
    });
    assert.deepEqual(calls.homeGround, { where: { developerId: "user-1" } });
    assert.deepEqual(collected.items, []);
  });
});
