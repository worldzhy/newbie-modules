import assert from "node:assert/strict";
import { test } from "node:test";
import { BadRequestException, ConflictException } from "@nestjs/common";
import type { PrismaService } from "@devbie/newbie/prisma/prisma.service";

import { EvaluationSubjectService, normalizeSubjectCode } from "./evaluation-subject.service";

/**
 * Behavior-level test for the subject code (ADR-081 D1): the code is a second
 * display name — structurally checked by the skeleton, changeable at any time,
 * and a code another subject already holds is a conflict, not an overwrite.
 */

function serviceFor(prisma: Partial<PrismaService>) {
  return new EvaluationSubjectService(prisma as unknown as PrismaService);
}

function uniqueCodeViolation(message = "Unique constraint failed on the fields: (`code`)") {
  const error = new Error(message) as Error & { code: string };
  error.code = "P2002";
  return error;
}

test("a subject code is 2-4 characters of A-Z or 0-9, and an empty value clears it", () => {
  assert.equal(normalizeSubjectCode("XYZ"), "XYZ");
  assert.equal(normalizeSubjectCode(" DDZ1 "), "DDZ1");
  assert.equal(normalizeSubjectCode(""), null);
  assert.equal(normalizeSubjectCode(null), null);
  assert.equal(normalizeSubjectCode(undefined), null);

  for (const invalid of ["X", "TOOLONG", "xyz", "X-Y", "代码"]) {
    assert.throws(() => normalizeSubjectCode(invalid), BadRequestException, `expected "${invalid}" to be rejected`);
  }
});

test("a code already used by another subject is a 409, never a silent overwrite", async () => {
  const service = serviceFor({
    evaluationSubject: {
      update: async () => {
        throw uniqueCodeViolation();
      },
    } as unknown as PrismaService["evaluationSubject"],
  });

  await assert.rejects(
    service.updateSubjectIdentity("11111111-1111-4111-8111-111111111111", { code: "XYZ" }),
    (error: unknown) => error instanceof ConflictException,
  );
});

test("a re-registration that names no code keeps the stored one; an explicit null clears it", async () => {
  const calls: Array<{ update: Record<string, unknown> }> = [];
  const service = serviceFor({
    evaluationSubject: {
      upsert: async (args: { update: Record<string, unknown> }) => {
        calls.push(args);
        return args;
      },
    } as unknown as PrismaService["evaluationSubject"],
  });

  const descriptor = {
    subjectType: "security-evaluation",
    kind: "repository",
    subjectKey: "github:acme/api",
    displayName: "acme/api",
  };
  await service.getOrCreateSubject(descriptor);
  assert.equal("code" in calls[0].update, false);

  await service.getOrCreateSubject({ ...descriptor, code: null });
  assert.equal(calls[1].update.code, null);
});
