import { BadRequestException } from "@nestjs/common";
import type { EvaluationSubjectDescriptor } from "@modules/evaluation/ports/evaluation.contracts";

import {
  SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT,
  SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY,
  SECURITY_EVALUATION_SUBJECT_TYPE,
} from "../security-evaluation.constants";
import {
  normalizeAwsAccountId,
  normalizeAwsRegions,
  normalizeRepositoryCoordinate,
  repositorySubjectKey,
} from "./security-evaluation-subject-coordinate";

export interface SecurityEvaluationAssetKnowledgeItemInput {
  type: string;
  key: string;
  value: Record<string, unknown> | null;
}

/**
 * One subject submission (ADR-068 D8, ADR-070 D3). Identity is the platform-level
 * subject coordinate; there is no provenance row. Kinds that declare a natural
 * coordinate (`repository`, `aws-account`) also carry their material, and the
 * module derives the coordinate from it — a submission never supplies a host id.
 */
export interface IngestSecurityEvaluationSubjectInput {
  kind: string;
  /** Required for kinds without material; for material kinds it may only echo the derived key. */
  subjectKey?: string;
  displayName: string;
  /**
   * Human-reference code prefixed to this subject's finding numbers (ADR-081).
   * Same nature as displayName: optional, mutable, never part of the identity.
   */
  code?: string | null;
  metadata?: Record<string, unknown>;
  /**
   * Opaque pointer to the host credentials this subject is evaluated with
   * (e.g. `"aws-binding:<id>"` for an aws-account subject). Captured here —
   * the registration point — so evidence collection never has to rediscover
   * credentials. The module stores it verbatim and never resolves it.
   */
  credentialRef?: string | null;
  /** Repository material of a `repository` subject (ADR-070 D1, D2). */
  repository?: {
    provider: string;
    namespace: string;
    name: string;
    url?: string | null;
  };
  /** AWS account material of an `aws-account` subject (ADR-070 D1, D2). */
  awsAccount?: {
    accountId: string;
    defaultRegion?: string | null;
    regions?: readonly string[];
  };
  /** Web-origin material of a `web-origin` subject (ADR-072 D2); omitted paths mean `{}`. */
  webOrigin?: {
    targetPaths?: Record<string, string>;
  };
}

/** Field-level material update (ADR-072 D3); the subject kind decides which fields are legal. */
export interface UpdateSecurityEvaluationSubjectMaterialInput {
  targetPaths?: Record<string, string>;
  url?: string | null;
  defaultRegion?: string | null;
  regions?: readonly string[];
}

export interface IngestSecurityEvaluationSubjectResult {
  subjectId: string;
}

export interface ListSecurityEvaluationAssetKnowledgeItemsInput {
  subjectId: string;
  type?: string;
  page?: number;
  pageSize?: number;
}

export interface ListSecurityEvaluationSubjectsInput {
  kind?: string;
  page?: number;
  pageSize?: number;
}

export interface PreparedSubjectSubmission {
  descriptor: EvaluationSubjectDescriptor;
  repository?: { provider: string; namespace: string; name: string; url: string | null };
  awsAccount?: { accountId: string; defaultRegion?: string | null; regions?: string[] };
}

/**
 * Turn one submission into the subject descriptor plus its material. The
 * coordinate is always re-derived from the material, so the module never trusts
 * a host-side key; a submitted key may only echo the result.
 */
export function prepareSubmission(submission: IngestSecurityEvaluationSubjectInput): PreparedSubjectSubmission {
  const declaredMaterials = [submission.repository, submission.awsAccount, submission.webOrigin].filter(Boolean);
  if (declaredMaterials.length > 1) {
    throw new BadRequestException("A submission declares the material of exactly one kind.");
  }
  const displayName = submission.displayName;
  const base = {
    subjectType: SECURITY_EVALUATION_SUBJECT_TYPE,
    kind: submission.kind,
    displayName,
    code: submission.code,
    metadata: submission.metadata,
    credentialRef: submission.credentialRef,
  };

  if (submission.kind === SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY) {
    if (!submission.repository) {
      throw new BadRequestException(
        "A repository subject requires its repository coordinate (provider, namespace, name).",
      );
    }
    const coordinate = normalizeRepositoryCoordinate(submission.repository);
    const subjectKey = repositorySubjectKey(coordinate);
    assertSubjectKeyMatches(submission, subjectKey);
    return {
      descriptor: { ...base, subjectKey },
      repository: { ...coordinate, url: normalizeRepositoryUrl(submission.repository.url) },
    };
  }

  if (submission.kind === SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT) {
    if (!submission.awsAccount) {
      throw new BadRequestException("An aws-account subject requires its accountId.");
    }
    const accountId = normalizeAwsAccountId(submission.awsAccount.accountId);
    assertSubjectKeyMatches(submission, accountId);
    return {
      descriptor: { ...base, subjectKey: accountId },
      awsAccount: {
        accountId,
        defaultRegion: submission.awsAccount.defaultRegion?.trim() || null,
        regions: normalizeAwsRegions(submission.awsAccount.regions),
      },
    };
  }

  if (submission.repository || submission.awsAccount) {
    throw new BadRequestException(`Subject kind "${submission.kind}" carries no repository or aws-account material.`);
  }
  if (submission.webOrigin) {
    throw new BadRequestException(`Subject kind "${submission.kind}" carries no web-origin material.`);
  }
  const subjectKey = submission.subjectKey?.trim();
  if (!subjectKey) {
    throw new BadRequestException(`A ${submission.kind} subject requires its subjectKey.`);
  }
  return { descriptor: { ...base, subjectKey } };
}

function assertSubjectKeyMatches(submission: IngestSecurityEvaluationSubjectInput, derived: string): void {
  const submitted = submission.subjectKey?.trim();
  if (submitted && submitted !== derived) {
    throw new BadRequestException(
      `subjectKey "${submitted}" does not match the natural key "${derived}" of this ${submission.kind} subject.`,
    );
  }
}

/** Reject body fields that belong to another kind instead of silently ignoring them (ADR-072 D3). */
export function assertMaterialFields(
  input: UpdateSecurityEvaluationSubjectMaterialInput,
  allowed: readonly string[],
): void {
  const provided = Object.entries(input)
    .filter(([, value]) => value !== undefined)
    .map(([field]) => field);
  const rejected = provided.filter((field) => !allowed.includes(field));
  if (rejected.length > 0) {
    throw new BadRequestException(`This subject kind accepts only ${allowed.join(", ")}; got ${rejected.join(", ")}.`);
  }
}

export function normalizeRepositoryUrl(url: string | null | undefined): string | null {
  const normalized = url?.trim() ?? "";
  if (!normalized) return null;
  if (normalized.length > 255) {
    throw new BadRequestException("Repository url must be at most 255 characters.");
  }
  return normalized;
}
