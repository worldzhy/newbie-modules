import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";

import {
  EVALUATION_SUBJECT_CODE_PATTERN,
  EvaluationSubjectDescriptor,
  EvaluationSubjectRef,
} from "./ports/evaluation.contracts";

export interface ListEvaluationSubjectsInput {
  subjectType: string;
  kind: string;
  /** Omitted lists every subject of the kind. */
  subjectKey?: string;
  page?: number;
  pageSize?: number;
}

/**
 * EvaluationSubjectService — the subject registry (ADR-020 D1, ADR-068,
 * ADR-069).
 *
 * Identity is `(subjectType, kind, subjectKey)`. The skeleton stores what the
 * host submits and never enumerates or interprets it: no host entity leaks in
 * here.
 */
@Injectable()
export class EvaluationSubjectService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Idempotent: the same natural key always resolves to the same row.
   *
   * `client` lets a feature compose subject creation into its own transaction
   * (e.g. registering an asset and its per-kind record atomically) without
   * duplicating the upsert semantics.
   */
  async getOrCreateSubject(descriptor: EvaluationSubjectDescriptor, client?: Prisma.TransactionClient) {
    const code = normalizeSubjectCode(descriptor.code);
    return (client ?? this.prisma).evaluationSubject.upsert({
      where: {
        subjectType_kind_subjectKey: {
          subjectType: descriptor.subjectType,
          kind: descriptor.kind,
          subjectKey: descriptor.subjectKey,
        },
      },
      create: {
        subjectType: descriptor.subjectType,
        kind: descriptor.kind,
        subjectKey: descriptor.subjectKey,
        displayName: descriptor.displayName,
        code,
        metadata: descriptor.metadata as Prisma.InputJsonValue | undefined,
        credentialRef: descriptor.credentialRef ?? null,
      },
      update: {
        displayName: descriptor.displayName,
        // A re-registration that does not name a code never clears the stored
        // one; an explicit null does (ADR-081 D1).
        ...(descriptor.code !== undefined ? { code } : {}),
        metadata: descriptor.metadata as Prisma.InputJsonValue | undefined,
        // A re-registration refreshes the pointer (the credential it names may
        // have been recreated); a submission that omits it never clears the
        // stored value.
        ...(descriptor.credentialRef !== undefined ? { credentialRef: descriptor.credentialRef } : {}),
      },
    });
  }

  /**
   * Strict creation: an existing `(subjectType, kind, subjectKey)` is a conflict
   * carrying the existing id, never a silent upsert (ADR-072 D1).
   *
   * `client` lets a feature create the subject and its per-kind record in one
   * transaction, exactly like `getOrCreateSubject`.
   */
  async createSubject(descriptor: EvaluationSubjectDescriptor, client?: Prisma.TransactionClient) {
    const prisma = client ?? this.prisma;
    const key = {
      subjectType: descriptor.subjectType,
      kind: descriptor.kind,
      subjectKey: descriptor.subjectKey,
    };
    const where = { subjectType_kind_subjectKey: key };
    const existing = await prisma.evaluationSubject.findUnique({ where, select: { id: true } });
    if (existing) throw subjectConflict(key, existing.id);

    try {
      return await prisma.evaluationSubject.create({
        data: {
          ...key,
          displayName: descriptor.displayName,
          code: normalizeSubjectCode(descriptor.code),
          metadata: descriptor.metadata as Prisma.InputJsonValue | undefined,
          credentialRef: descriptor.credentialRef ?? null,
        },
      });
    } catch (error) {
      // A concurrent creation lost the unique-key race: the outcome is the same
      // conflict, and the id still comes from the row that won. Read outside the
      // failed transaction, which is already aborted on a real database.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        if (isSubjectCodeConflict(error)) throw subjectCodeConflict(descriptor.code);
        const winner = await this.prisma.evaluationSubject.findUnique({ where, select: { id: true } });
        if (winner) throw subjectConflict(key, winner.id);
      }
      throw error;
    }
  }

  async getSubject(id: string) {
    const subject = await this.prisma.evaluationSubject.findUnique({ where: { id } });
    if (!subject) throw new NotFoundException(`Evaluation subject ${id} not found`);
    return subject;
  }

  /**
   * Update the mutable identity fields of a subject (ADR-072 D3, ADR-081 D1).
   * `code` is a second display name — changeable at any time, with no guard
   * beyond the unique key: nothing reads the old value back as a key, so a taken
   * code is simply a 409.
   */
  async updateSubjectIdentity(subjectId: string, input: { displayName?: string; code?: string | null }) {
    const data: Prisma.EvaluationSubjectUpdateInput = {};
    if (input.displayName !== undefined) data.displayName = input.displayName;
    if (input.code !== undefined) data.code = normalizeSubjectCode(input.code);
    try {
      return await this.prisma.evaluationSubject.update({ where: { id: subjectId }, data });
    } catch (error) {
      if (isSubjectCodeConflict(error)) throw subjectCodeConflict(input.code);
      throw error;
    }
  }

  async listSubjects(query: ListEvaluationSubjectsInput) {
    return this.prisma.findManyInManyPages({
      model: Prisma.ModelName.EvaluationSubject,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: {
        where: {
          subjectType: query.subjectType,
          kind: query.kind,
          ...(query.subjectKey ? { subjectKey: query.subjectKey } : {}),
        },
        orderBy: [{ displayName: "asc" }, { id: "asc" }],
      },
    });
  }
}

/** Shape every host must produce for a subject code (ADR-081 D1). */
export { EVALUATION_SUBJECT_CODE_PATTERN };

/**
 * Structural check of a subject code — the skeleton does not interpret the
 * letters, it only guarantees that every host emits the same shape. An empty
 * value clears the code; `undefined` is the caller's "leave it alone", decided
 * at the write site.
 */
export function normalizeSubjectCode(code: string | null | undefined): string | null {
  if (code === null || code === undefined) return null;
  const normalized = code.trim();
  if (!normalized) return null;
  if (!EVALUATION_SUBJECT_CODE_PATTERN.test(normalized)) {
    throw new BadRequestException(
      `Subject code "${normalized}" must be 2-4 characters of A-Z or 0-9 (example: "XYZ").`,
    );
  }
  return normalized;
}

/** Conflict body of a strict creation: the caller can read or update the existing subject (ADR-072 D1). */
function subjectConflict(
  key: { subjectType: string; kind: string; subjectKey: string },
  subjectId: string,
): ConflictException {
  return new ConflictException({
    message: `Subject (${key.subjectType}, ${key.kind}, ${key.subjectKey}) already exists.`,
    subjectId,
  });
}

/** A code is globally unique; taking one that is in use is a conflict, not an update. */
function subjectCodeConflict(code: string | null | undefined): ConflictException {
  return new ConflictException({
    message: `Subject code "${code ?? ""}" is already used by another subject.`,
    code: code ?? null,
  });
}

/** P2002 on the code unique key, told apart from the natural-key one. */
function isSubjectCodeConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, meta, message } = error as {
    code?: unknown;
    meta?: { target?: unknown };
    message?: unknown;
  };
  if (code !== "P2002") return false;
  const target = meta?.target;
  if (Array.isArray(target) && target.map(String).includes("code")) return true;
  if (typeof target === "string" && target.includes("code")) return true;
  if (typeof message !== "string") return false;
  return message.includes("EvaluationSubject_code_key") || /\(`?code`?\)/.test(message);
}

/** Detach a stored subject from Prisma for the ports. */
export function toSubjectRef(subject: {
  id: string;
  subjectType: string;
  kind: string;
  subjectKey: string;
  displayName: string;
  code?: string | null;
  credentialRef?: string | null;
}): EvaluationSubjectRef {
  return {
    id: subject.id,
    subjectType: subject.subjectType,
    kind: subject.kind,
    subjectKey: subject.subjectKey,
    displayName: subject.displayName,
    code: subject.code ?? null,
    credentialRef: subject.credentialRef ?? null,
  };
}
