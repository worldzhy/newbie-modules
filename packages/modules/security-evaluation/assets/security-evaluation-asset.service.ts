import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { EvaluationRunStatus, Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { EvaluationSubjectService } from "@modules/evaluation/evaluation-subject.service";

import {
  SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT,
  SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY,
  SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN,
  SECURITY_EVALUATION_SUBJECT_TYPE,
} from "../security-evaluation.constants";
import type { SecurityEvaluationSubjectMaterial } from "../security-evaluation-material.dto";
import type {
  WebOriginVerificationCheckResponseDto,
  WebOriginVerificationDto,
} from "../security-evaluation-web-origin.dto";
import { SecurityEvaluationWebOriginService } from "./security-evaluation-web-origin.service";
import { normalizeAwsRegions } from "./security-evaluation-subject-coordinate";
import {
  assertMaterialFields,
  normalizeRepositoryUrl,
  prepareSubmission,
  type IngestSecurityEvaluationSubjectInput,
  type IngestSecurityEvaluationSubjectResult,
  type ListSecurityEvaluationAssetKnowledgeItemsInput,
  type ListSecurityEvaluationSubjectsInput,
  type SecurityEvaluationAssetKnowledgeItemInput,
  type UpdateSecurityEvaluationSubjectMaterialInput,
} from "./security-evaluation-subject-submission";
import { SecurityEvaluationKnowledgeStore } from "./security-evaluation-knowledge.store";

export type {
  IngestSecurityEvaluationSubjectInput,
  IngestSecurityEvaluationSubjectResult,
  ListSecurityEvaluationAssetKnowledgeItemsInput,
  ListSecurityEvaluationSubjectsInput,
  SecurityEvaluationAssetKnowledgeItemInput,
  UpdateSecurityEvaluationSubjectMaterialInput,
} from "./security-evaluation-subject-submission";

/**
 * SecurityEvaluationAssetService — the platform-level subject ingest contract
 * and the current-state knowledge store (ADR-022, ADR-039, ADR-068 D7).
 *
 * The subject coordinate belongs to the skeleton; this service no longer keeps
 * an inventory row of its own. Identity is `(subjectType, kind, subjectKey)`, so
 * several projects referencing the same repository share one subject, one run
 * history and one finding set, while a different feature evaluating the same
 * kind keeps its own row (ADR-069). Knowledge items hang off the subject id with a
 * plain scalar — foreign keys never cross schema boundaries.
 */
@Injectable()
export class SecurityEvaluationAssetService {
  private readonly knowledge: SecurityEvaluationKnowledgeStore;

  constructor(
    private readonly prisma: PrismaService,
    private readonly subjects: EvaluationSubjectService,
    private readonly webOrigins: SecurityEvaluationWebOriginService,
  ) {
    this.knowledge = new SecurityEvaluationKnowledgeStore(prisma);
  }

  /**
   * Ingest subjects: upsert the platform-level subject and, for material kinds,
   * its material row in the same transaction (ADR-070 D3). Idempotent per
   * `(subjectType, kind, subjectKey)`.
   */
  async ingest(
    submissions: readonly IngestSecurityEvaluationSubjectInput[],
  ): Promise<IngestSecurityEvaluationSubjectResult[]> {
    const results: IngestSecurityEvaluationSubjectResult[] = [];
    for (const submission of submissions) {
      // A web origin's material is its verification record (token, target
      // paths, status); registering it through the module service keeps ingest
      // and the project-level registration path writing the same row shape.
      if (submission.kind === SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN) {
        results.push({ subjectId: await this.ingestWebOrigin(submission) });
        continue;
      }

      const prepared = prepareSubmission(submission);
      const subject = await this.prisma.$transaction(async (transaction) => {
        const created = await this.subjects.getOrCreateSubject(prepared.descriptor, transaction);
        if (prepared.repository) {
          await transaction.securityEvaluationRepository.upsert({
            where: {
              provider_namespace_name: {
                provider: prepared.repository.provider,
                namespace: prepared.repository.namespace,
                name: prepared.repository.name,
              },
            },
            create: {
              subjectId: created.id,
              ...prepared.repository,
            },
            update: {
              url: prepared.repository.url,
              isActive: true,
            },
          });
        }
        if (prepared.awsAccount) {
          const { accountId, defaultRegion, regions } = prepared.awsAccount;
          await transaction.securityEvaluationAwsAccount.upsert({
            where: { accountId },
            create: { subjectId: created.id, accountId, defaultRegion, regions },
            update: {
              isActive: true,
              ...(defaultRegion !== undefined ? { defaultRegion } : {}),
              ...(regions !== undefined ? { regions } : {}),
            },
          });
        }
        return created;
      });
      results.push({ subjectId: subject.id });
    }
    return results;
  }

  /**
   * Create one subject with its material in a single transaction (ADR-072 D1,
   * D2). Strict Create: an existing `(subjectType, kind, subjectKey)` is a
   * conflict carrying the existing subject id — idempotent alignment belongs to
   * `ingest`.
   */
  async create(submission: IngestSecurityEvaluationSubjectInput): Promise<IngestSecurityEvaluationSubjectResult> {
    if (submission.kind === SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN) {
      const origin = submission.subjectKey?.trim();
      if (!origin) {
        throw new BadRequestException("A web-origin subject requires its subjectKey (the canonical origin).");
      }
      if (submission.repository || submission.awsAccount) {
        throw new BadRequestException(`Subject kind "web-origin" carries no repository or aws-account material.`);
      }
      const registration = await this.webOrigins.createStrict({
        origin,
        label: submission.displayName,
        code: submission.code,
        targetPaths: submission.webOrigin?.targetPaths,
      });
      return { subjectId: registration.subjectId };
    }

    const prepared = prepareSubmission(submission);
    const subject = await this.prisma.$transaction(async (transaction) => {
      const created = await this.subjects.createSubject(prepared.descriptor, transaction);
      if (prepared.repository) {
        await transaction.securityEvaluationRepository.create({
          data: { subjectId: created.id, ...prepared.repository },
        });
      }
      if (prepared.awsAccount) {
        await transaction.securityEvaluationAwsAccount.create({
          data: {
            subjectId: created.id,
            accountId: prepared.awsAccount.accountId,
            defaultRegion: prepared.awsAccount.defaultRegion ?? null,
            regions: prepared.awsAccount.regions ?? [],
          },
        });
      }
      return created;
    });
    return { subjectId: subject.id };
  }

  /**
   * `PATCH /subjects/:subjectId` (ADR-072 D3, ADR-081 D1): the display name and
   * the code are the mutable identity fields. The kind and key are the subject
   * itself. A code already taken by another subject is a 409 raised by the module.
   */
  async updateSubject(subjectId: string, input: { displayName?: string; code?: string | null }) {
    await this.getSubject(subjectId);
    if (input.displayName === undefined && input.code === undefined) {
      throw new BadRequestException("PATCH requires displayName or code; the subject kind and key are immutable.");
    }
    const displayName = input.displayName?.trim();
    if (input.displayName !== undefined && !displayName) {
      throw new BadRequestException("displayName must not be empty.");
    }
    return this.subjects.updateSubjectIdentity(subjectId, {
      ...(displayName !== undefined ? { displayName } : {}),
      ...(input.code !== undefined ? { code: input.code } : {}),
    });
  }

  /**
   * `DELETE /subjects/:subjectId` (ADR-072): remove the subject and everything
   * scoped to it. The skeleton cascades runs, results, findings and remediation
   * plans; this module's own rows hang off the subject by a plain scalar, so
   * they are deleted here in the same transaction. An in-flight run blocks the
   * delete rather than leaving a worker writing to a vanished subject.
   */
  async deleteSubject(subjectId: string): Promise<void> {
    await this.getSubject(subjectId);
    const activeRunCount = await this.prisma.evaluationRun.count({
      where: {
        subjectId,
        status: { in: [EvaluationRunStatus.QUEUED, EvaluationRunStatus.RUNNING] },
      },
    });
    if (activeRunCount > 0) {
      throw new ConflictException(`Subject ${subjectId} is being evaluated; wait for the run to finish.`);
    }
    const scope = { where: { subjectId } };
    await this.prisma.$transaction([
      this.prisma.securityEvaluationWebOrigin.deleteMany(scope),
      this.prisma.securityEvaluationRepository.deleteMany(scope),
      this.prisma.securityEvaluationAwsAccount.deleteMany(scope),
      this.prisma.securityEvaluationAwsConfigKnowledgeItem.deleteMany(scope),
      this.prisma.securityEvaluationNpmPackageKnowledgeItem.deleteMany(scope),
      this.prisma.securityEvaluationCodeScanVerdictCache.deleteMany(scope),
      this.prisma.securityEvaluationCodeScanFileExcerpt.deleteMany(scope),
      this.prisma.evaluationSubject.delete({ where: { id: subjectId } }),
    ]);
  }

  /**
   * `PUT /subjects/:subjectId/material` (ADR-072 D3): replace the mutable
   * material fields of the kind. Omitted fields fall back to the kind's defaults.
   */
  async replaceMaterial(
    subjectId: string,
    input: UpdateSecurityEvaluationSubjectMaterialInput,
  ): Promise<SecurityEvaluationSubjectMaterial> {
    const subject = await this.getSubject(subjectId);
    switch (subject.kind) {
      case SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN:
        assertMaterialFields(input, ["targetPaths"]);
        return this.webOrigins.replaceTargetPaths(subjectId, input.targetPaths);
      case SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY: {
        assertMaterialFields(input, ["url"]);
        await this.requireRepositoryMaterial(subjectId);
        await this.prisma.securityEvaluationRepository.update({
          where: { subjectId },
          data: { url: normalizeRepositoryUrl(input.url) },
        });
        return this.material(subjectId);
      }
      case SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT: {
        assertMaterialFields(input, ["defaultRegion", "regions"]);
        await this.requireAwsAccountMaterial(subjectId);
        await this.prisma.securityEvaluationAwsAccount.update({
          where: { subjectId },
          data: {
            defaultRegion: input.defaultRegion?.trim() || null,
            regions: normalizeAwsRegions(input.regions) ?? [],
          },
        });
        return this.material(subjectId);
      }
      default:
        throw new NotFoundException(`Subject ${subjectId} carries no material for kind "${subject.kind}"`);
    }
  }

  /**
   * `PATCH /subjects/:subjectId/material` (ADR-072 D3): only the fields present
   * in the request change. For a web origin the map merges by role, so editing
   * one path never drops the others.
   */
  async patchMaterial(
    subjectId: string,
    input: UpdateSecurityEvaluationSubjectMaterialInput,
  ): Promise<SecurityEvaluationSubjectMaterial> {
    const subject = await this.getSubject(subjectId);
    switch (subject.kind) {
      case SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN:
        assertMaterialFields(input, ["targetPaths"]);
        if (input.targetPaths === undefined) {
          throw new BadRequestException(
            "PATCH requires at least one field; targetPaths is the only one of a web origin.",
          );
        }
        return this.webOrigins.patchTargetPaths(subjectId, input.targetPaths);
      case SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY: {
        assertMaterialFields(input, ["url"]);
        if (input.url === undefined) {
          throw new BadRequestException("PATCH requires at least one field; url is the only one of a repository.");
        }
        await this.requireRepositoryMaterial(subjectId);
        await this.prisma.securityEvaluationRepository.update({
          where: { subjectId },
          data: { url: normalizeRepositoryUrl(input.url) },
        });
        return this.material(subjectId);
      }
      case SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT: {
        assertMaterialFields(input, ["defaultRegion", "regions"]);
        const regions = normalizeAwsRegions(input.regions);
        if (input.defaultRegion === undefined && regions === undefined) {
          throw new BadRequestException(
            "PATCH requires at least one field; defaultRegion and regions are the mutable ones of an aws-account.",
          );
        }
        await this.requireAwsAccountMaterial(subjectId);
        await this.prisma.securityEvaluationAwsAccount.update({
          where: { subjectId },
          data: {
            ...(input.defaultRegion !== undefined ? { defaultRegion: input.defaultRegion?.trim() || null } : {}),
            ...(regions !== undefined ? { regions } : {}),
          },
        });
        return this.material(subjectId);
      }
      default:
        throw new NotFoundException(`Subject ${subjectId} carries no material for kind "${subject.kind}"`);
    }
  }

  private async requireRepositoryMaterial(subjectId: string) {
    const row = await this.prisma.securityEvaluationRepository.findUnique({ where: { subjectId } });
    if (!row) throw new NotFoundException(`Repository material of subject ${subjectId} not found`);
    return row;
  }

  private async requireAwsAccountMaterial(subjectId: string) {
    const row = await this.prisma.securityEvaluationAwsAccount.findUnique({ where: { subjectId } });
    if (!row) throw new NotFoundException(`AWS account material of subject ${subjectId} not found`);
    return row;
  }

  /**
   * Web-origin material is the verification record: registration generates the
   * token an operator publishes and keeps re-registration idempotent without
   * resetting an existing verification (ADR-066 §1).
   */
  private async ingestWebOrigin(submission: IngestSecurityEvaluationSubjectInput): Promise<string> {
    const origin = submission.subjectKey?.trim();
    if (!origin) {
      throw new BadRequestException(`A ${submission.kind} subject requires its subjectKey.`);
    }
    const registration = await this.webOrigins.create({
      origin,
      label: submission.displayName,
      code: submission.code,
      targetPaths: submission.webOrigin?.targetPaths,
    });
    return registration.subjectId;
  }

  /**
   * The material of one subject (ADR-071). Material hangs off the subject — the
   * kind only decides which branch is assembled, so a new kind adds a union
   * branch here instead of a new route.
   */
  async material(subjectId: string): Promise<SecurityEvaluationSubjectMaterial> {
    const subject = await this.getSubject(subjectId);
    switch (subject.kind) {
      case SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN:
        return this.webOrigins.detail(subjectId);
      case SECURITY_EVALUATION_SUBJECT_KIND_REPOSITORY: {
        const row = await this.prisma.securityEvaluationRepository.findUnique({ where: { subjectId } });
        if (!row) {
          throw new NotFoundException(`Repository material of subject ${subjectId} not found`);
        }
        return {
          kind: "repository",
          provider: row.provider,
          namespace: row.namespace,
          name: row.name,
          url: row.url,
          isActive: row.isActive,
        };
      }
      case SECURITY_EVALUATION_SUBJECT_KIND_AWS_ACCOUNT: {
        const row = await this.prisma.securityEvaluationAwsAccount.findUnique({ where: { subjectId } });
        if (!row) {
          throw new NotFoundException(`AWS account material of subject ${subjectId} not found`);
        }
        return {
          kind: "aws-account",
          accountId: row.accountId,
          defaultRegion: row.defaultRegion,
          regions: row.regions,
          isActive: row.isActive,
        };
      }
      default:
        throw new NotFoundException(`Subject ${subjectId} carries no material for kind "${subject.kind}"`);
    }
  }

  /**
   * Rotate the verification token of a web-origin subject (ADR-074 D2).
   * Rotation is web-origin specific, so another kind is a bad request, not a
   * missing resource.
   */
  async rotateMaterialVerificationToken(subjectId: string): Promise<WebOriginVerificationDto> {
    await this.assertWebOriginSubject(subjectId);
    return this.webOrigins.rotateVerificationToken(subjectId);
  }

  /** Probe both placements and persist the outcome (ADR-074 D3). */
  async checkMaterialVerification(subjectId: string): Promise<WebOriginVerificationCheckResponseDto> {
    await this.assertWebOriginSubject(subjectId);
    return this.webOrigins.checkVerification(subjectId);
  }

  private async assertWebOriginSubject(subjectId: string): Promise<void> {
    const subject = await this.getSubject(subjectId);
    if (subject.kind !== SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN) {
      throw new BadRequestException(
        `Subject ${subjectId} is a "${subject.kind}" subject; verification applies to web-origin subjects only.`,
      );
    }
  }

  private async getSubject(subjectId: string): Promise<{ kind: string }> {
    const subject = await this.prisma.evaluationSubject.findUnique({
      where: { id: subjectId },
      select: { kind: true, subjectType: true },
    });
    // A subject owned by another feature is invisible here, not material-less
    // (ADR-069): the write surface must not touch what it does not own.
    if (!subject || subject.subjectType !== SECURITY_EVALUATION_SUBJECT_TYPE) {
      throw new NotFoundException(`Security evaluation subject ${subjectId} not found`);
    }
    return { kind: subject.kind };
  }

  /**
   * Upsert current-state AWS configuration knowledge items. An item not
   * observed by this run keeps its old `observedAt`, which is how staleness
   * becomes visible without deleting rows.
   */
  async upsertAwsConfigKnowledgeItems(
    subjectId: string,
    items: readonly SecurityEvaluationAssetKnowledgeItemInput[],
    observedAt: Date,
  ) {
    await this.knowledge.upsertAwsConfig(subjectId, items, observedAt);
  }

  /** Same lifecycle as upsertAwsConfigKnowledgeItems, for npm package knowledge. */
  async upsertNpmPackageKnowledgeItems(
    subjectId: string,
    items: readonly SecurityEvaluationAssetKnowledgeItemInput[],
    observedAt: Date,
  ) {
    await this.knowledge.upsertNpmPackage(subjectId, items, observedAt);
  }

  /**
   * This feature's subject directory. There is no asset row any more (ADR-068
   * D7), so a directory read is a read of the skeleton's subject table; the
   * `subjectType` filter keeps subjects owned by other features (ADR-069) out.
   */
  async listSubjects(query: ListSecurityEvaluationSubjectsInput) {
    return this.prisma.findManyInManyPages({
      model: Prisma.ModelName.EvaluationSubject,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: {
        where: {
          subjectType: SECURITY_EVALUATION_SUBJECT_TYPE,
          ...(query.kind ? { kind: query.kind } : {}),
        },
        orderBy: [{ kind: "asc" as const }, { subjectKey: "asc" as const }],
      },
    });
  }

  async listKnowledgeItems(query: ListSecurityEvaluationAssetKnowledgeItemsInput) {
    const subject = await this.getSubject(query.subjectId);
    return this.knowledge.list(query, subject.kind);
  }
}
