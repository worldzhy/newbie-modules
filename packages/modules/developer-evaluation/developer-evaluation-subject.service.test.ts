import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConflictException, NotFoundException } from "@nestjs/common";

import { DeveloperEvaluationSubjectService } from "./developer-evaluation-subject.service";

function buildService(user: Record<string, unknown> | null = { id: "user-1", name: "Ada", email: "ada@dev.test" }) {
  const calls: unknown[] = [];
  const service = new DeveloperEvaluationSubjectService(
    {
      createSubject: async (descriptor: unknown) => {
        calls.push(descriptor);
        return { id: "subject-1" };
      },
    } as never,
    { user: { findUnique: async () => user } } as never,
  );
  return { service, calls };
}

describe("DeveloperEvaluationSubjectService.registerMember", () => {
  it("registers the member without creating an evaluation run", async () => {
    const { service, calls } = buildService();
    const result = await service.registerMember("user-1");
    assert.deepEqual(result, { id: "subject-1" });
    assert.deepEqual(calls, [
      {
        subjectType: "developer-evaluation",
        kind: "developer",
        subjectKey: "user-1",
        displayName: "Ada",
      },
    ]);
  });

  it("rejects an unknown user before touching the subject registry", async () => {
    const { service, calls } = buildService(null);
    await assert.rejects(service.registerMember("missing"), NotFoundException);
    assert.deepEqual(calls, []);
  });

  it("surfaces an existing member as a conflict", async () => {
    const service = new DeveloperEvaluationSubjectService(
      { createSubject: async () => Promise.reject(new ConflictException("exists")) } as never,
      { user: { findUnique: async () => ({ id: "user-1", name: "Ada" }) } } as never,
    );
    await assert.rejects(service.registerMember("user-1"), ConflictException);
  });
});
