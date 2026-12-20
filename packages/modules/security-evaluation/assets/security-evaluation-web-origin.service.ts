import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";
import { EvaluationSubjectService } from "@modules/evaluation/evaluation-subject.service";
import {
  buildAssetVerificationFailureUpdate,
  buildAssetVerificationSuccessUpdate,
  parseEvaluationTargetPaths,
} from "@modules/evaluation/evaluation-asset-verification";

import {
  SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN,
  SECURITY_EVALUATION_SUBJECT_TYPE,
  SECURITY_EVALUATION_WEB_ORIGIN_DNS_TXT_NAME_PREFIX,
  SECURITY_EVALUATION_WEB_ORIGIN_DNS_TXT_VALUE_PREFIX,
  SECURITY_EVALUATION_WEB_ORIGIN_PATH_ROLES,
  SECURITY_EVALUATION_WEB_ORIGIN_REVERIFY_FAILURE_THRESHOLD,
  SECURITY_EVALUATION_WEB_ORIGIN_TOKEN_BYTES,
  SECURITY_EVALUATION_WEB_ORIGIN_VERIFICATION_INTERVAL_DAYS,
  SECURITY_EVALUATION_WEB_ORIGIN_VERIFICATION_METHODS,
  SECURITY_EVALUATION_WEB_ORIGIN_WELL_KNOWN_PATH,
  type SecurityEvaluationWebOriginVerificationMethod,
  type SecurityEvaluationWebOriginVerificationStatus,
} from "../security-evaluation.constants";
import type { SecurityEvaluationWebOriginMaterialDto } from "../security-evaluation-material.dto";
import type {
  WebOriginVerificationCheckResponseDto,
  WebOriginVerificationDto,
} from "../security-evaluation-web-origin.dto";
import {
  VerificationFetchAccess,
  securityEvaluationVerificationFetchAccessToken,
} from "../ports/web-origin-verification-access.port";

const DAYS_MS = 86_400_000;

export interface CreateSecurityEvaluationWebOriginInput {
  /** Origin (`scheme://host[:port]`); normalized before anything is written. */
  origin: string;
  /** Label shown in the UI; defaults to the normalized origin. */
  label?: string;
  /** Human-reference code prefixed to finding numbers (ADR-081); optional. */
  code?: string | null;
  /** Path role → relative path; unknown roles are rejected. */
  targetPaths?: Record<string, string>;
}

export interface SecurityEvaluationWebOriginRegistration {
  subjectId: string;
  webOriginId: string;
  origin: string;
  verificationStatus: SecurityEvaluationWebOriginVerificationStatus;
  verificationToken: string;
}

/**
 * SecurityEvaluationWebOriginService — registration and ownership verification
 * of web-origin subjects (ADR-066 §1, ADR-044 §2, ADR-068 D7).
 *
 * Registration is one transaction: the subject and the web-origin record
 * either both exist or neither do, so a half-registered origin can never enter
 * the evaluation pipeline. Identity lives on the subject (`subjectKey` is the
 * normalized origin, `displayName` the label) — this service only owns what is
 * specific to a web origin: target paths and the verification lifecycle. Provenance lives in the host (ADR-068 D8).
 *
 * Verification is host-driven: the module generates the token and compares
 * published values through `VerificationFetchAccess`, but never performs
 * network I/O itself. Decay is a scheduled platform job (ADR-093): the host
 * calls `reverifyDue` from a daily job, so no read path probes an origin and
 * an origin whose failures exceed the configured threshold drops to `FAILED`
 * and stops being admitted.
 */
@Injectable()
export class SecurityEvaluationWebOriginService {
  private readonly logger = new Logger(SecurityEvaluationWebOriginService.name);
  private readonly verificationIntervalMs = SECURITY_EVALUATION_WEB_ORIGIN_VERIFICATION_INTERVAL_DAYS * DAYS_MS;
  private readonly reverifyFailureThreshold = SECURITY_EVALUATION_WEB_ORIGIN_REVERIFY_FAILURE_THRESHOLD;
  private readonly tokenBytes = SECURITY_EVALUATION_WEB_ORIGIN_TOKEN_BYTES;

  constructor(
    private readonly prisma: PrismaService,
    private readonly subjects: EvaluationSubjectService,
    @Optional()
    @Inject(securityEvaluationVerificationFetchAccessToken)
    private readonly verificationFetch?: VerificationFetchAccess,
  ) {}

  /**
   * Register an origin idempotently (host alignment): platform-level subject +
   * verification record, atomically. Re-registration refreshes the label and, when
   * supplied, the target paths; it never resets verification and never clears
   * paths the submission does not mention (ADR-072 D3).
   */
  async create(input: CreateSecurityEvaluationWebOriginInput): Promise<SecurityEvaluationWebOriginRegistration> {
    return this.register(input, true);
  }

  /**
   * Register an origin strictly (REST Create, ADR-072 D1): an origin that is
   * already a subject is a conflict carrying the existing subject id.
   */
  async createStrict(input: CreateSecurityEvaluationWebOriginInput): Promise<SecurityEvaluationWebOriginRegistration> {
    return this.register(input, false);
  }

  private async register(
    input: CreateSecurityEvaluationWebOriginInput,
    idempotent: boolean,
  ): Promise<SecurityEvaluationWebOriginRegistration> {
    const origin = normalizeWebOrigin(input.origin);
    const targetPaths = input.targetPaths === undefined ? undefined : normalizeTargetPaths(input.targetPaths);
    const label = input.label?.trim() || origin;
    const verificationToken = this.generateToken();

    return this.prisma.$transaction(async (transaction) => {
      const descriptor = {
        subjectType: SECURITY_EVALUATION_SUBJECT_TYPE,
        kind: SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN,
        subjectKey: origin,
        displayName: label,
        code: input.code,
      };
      const subject = idempotent
        ? await this.subjects.getOrCreateSubject(descriptor, transaction)
        : await this.subjects.createSubject(descriptor, transaction);
      const webOrigin = idempotent
        ? await transaction.securityEvaluationWebOrigin.upsert({
            where: { subjectId: subject.id },
            create: {
              subjectId: subject.id,
              targetPaths: (targetPaths ?? {}) as Prisma.InputJsonValue,
              verificationToken,
            },
            update: {
              ...(targetPaths !== undefined ? { targetPaths: targetPaths as Prisma.InputJsonValue } : {}),
            },
          })
        : await transaction.securityEvaluationWebOrigin.create({
            data: {
              subjectId: subject.id,
              targetPaths: (targetPaths ?? {}) as Prisma.InputJsonValue,
              verificationToken,
            },
          });

      return {
        subjectId: subject.id,
        webOriginId: webOrigin.id,
        origin,
        verificationStatus: webOrigin.verificationStatus as SecurityEvaluationWebOriginVerificationStatus,
        verificationToken: webOrigin.verificationToken,
      };
    });
  }

  /** Replace the whole target path map (`PUT`, ADR-072 D3); omitted means `{}`. */
  async replaceTargetPaths(
    subjectId: string,
    targetPaths?: Record<string, string>,
  ): Promise<SecurityEvaluationWebOriginMaterialDto> {
    await this.getWebOrigin(subjectId);
    await this.prisma.securityEvaluationWebOrigin.update({
      where: { subjectId },
      data: { targetPaths: normalizeTargetPaths(targetPaths) as Prisma.InputJsonValue },
    });
    return this.detail(subjectId);
  }

  /** Merge the supplied roles into the stored map (`PATCH`); other roles keep their paths. */
  async patchTargetPaths(
    subjectId: string,
    patch: Record<string, string>,
  ): Promise<SecurityEvaluationWebOriginMaterialDto> {
    const { row } = await this.getWebOrigin(subjectId);
    const targetPaths = { ...parseEvaluationTargetPaths(row.targetPaths), ...normalizeTargetPaths(patch) };
    await this.prisma.securityEvaluationWebOrigin.update({
      where: { subjectId },
      data: { targetPaths: targetPaths as Prisma.InputJsonValue },
    });
    return this.detail(subjectId);
  }

  /**
   * Issue a fresh token (ADR-074 D2). The old value stops matching immediately:
   * rotation is an explicit operator decision, not a side effect of opening the
   * verification panel, and a verified origin has to be revoked first because
   * rotating it would silently invalidate a proof that is in effect.
   */
  async rotateVerificationToken(subjectId: string): Promise<WebOriginVerificationDto> {
    const { row, subject } = await this.getWebOrigin(subjectId);
    if (row.verificationStatus === "REVOKED") {
      throw new BadRequestException(`Web origin ${subject.subjectKey} is revoked and cannot be verified.`);
    }
    if (row.verificationStatus === "VERIFIED") {
      throw new BadRequestException(
        `Web origin ${subject.subjectKey} is already verified; revoke it before rotating the token.`,
      );
    }

    const token = this.generateToken();
    await this.prisma.securityEvaluationWebOrigin.update({
      where: { subjectId },
      data: { verificationToken: token, verificationFailureCount: 0, verificationStatus: "PENDING" },
    });
    return buildVerification(subject.subjectKey, token);
  }

  /**
   * Probe both placements in order (ADR-074 D3) and persist the outcome. The
   * method written on success is the evidence of which placement answered; a
   * failed check leaves the previous method untouched, and one check counts as
   * one failure regardless of how many placements were probed.
   */
  async checkVerification(subjectId: string): Promise<WebOriginVerificationCheckResponseDto> {
    const fetch = this.verificationFetch;
    if (!fetch) {
      throw new InternalServerErrorException(
        `${securityEvaluationVerificationFetchAccessToken} is not bound; the host must implement web-origin verification reads.`,
      );
    }

    const { row, subject } = await this.getWebOrigin(subjectId);
    if (row.verificationStatus === "REVOKED") {
      throw new BadRequestException(`Web origin ${subject.subjectKey} is revoked and cannot be verified.`);
    }

    const matchedMethod = await this.probePublishedToken(fetch, subject.subjectKey, row.verificationToken);
    const now = new Date();

    if (matchedMethod) {
      const updated = await this.prisma.securityEvaluationWebOrigin.update({
        where: { subjectId },
        data: buildAssetVerificationSuccessUpdate({
          method: matchedMethod,
          now,
          previousVerifiedAt: row.verifiedAt,
        }),
      });
      return toVerificationCheckResponse(subjectId, subject.subjectKey, updated);
    }

    const updated = await this.prisma.securityEvaluationWebOrigin.update({
      where: { subjectId },
      data: buildAssetVerificationFailureUpdate({
        previousFailureCount: row.verificationFailureCount,
        currentStatus: row.verificationStatus,
        failureThreshold: this.reverifyFailureThreshold,
      }),
    });
    return toVerificationCheckResponse(subjectId, subject.subjectKey, updated);
  }

  /** First placement that shows the token wins; DNS first, then `.well-known`. */
  private async probePublishedToken(
    fetch: VerificationFetchAccess,
    origin: string,
    token: string,
  ): Promise<SecurityEvaluationWebOriginVerificationMethod | null> {
    for (const method of SECURITY_EVALUATION_WEB_ORIGIN_VERIFICATION_METHODS) {
      if (await this.matchesPublishedToken(fetch, origin, method, token)) return method;
    }
    return null;
  }

  /**
   * Re-verify every active, verified origin whose proof is older than the
   * configured interval (ADR-093). Platform-level work: the host calls this
   * from a scheduled job and never from a read path, so no request pays for a
   * probe and no GET writes the verification row. A failed or errored probe
   * counts as one failure for that origin and never aborts the batch — the
   * shared failure counter decides when the status drops to `FAILED`.
   */
  async reverifyDue(now = new Date()): Promise<{ checked: number; failed: number }> {
    if (!this.verificationFetch) {
      throw new InternalServerErrorException(
        `${securityEvaluationVerificationFetchAccessToken} is not bound; the host must implement web-origin verification reads.`,
      );
    }

    const rows = await this.prisma.securityEvaluationWebOrigin.findMany({
      where: { isActive: true, verificationStatus: "VERIFIED" },
      select: { subjectId: true, lastVerifiedAt: true },
      orderBy: { subjectId: "asc" },
    });
    const due = rows.filter(
      (row) => !row.lastVerifiedAt || now.getTime() - row.lastVerifiedAt.getTime() >= this.verificationIntervalMs,
    );

    let failed = 0;
    for (const row of due) {
      try {
        const result = await this.checkVerification(row.subjectId);
        if (result.status !== "VERIFIED") failed += 1;
      } catch (error) {
        failed += 1;
        this.logger.warn(`Re-verification of ${row.subjectId} failed: ${getErrorMessage(error)}`);
      }
    }
    return { checked: due.length, failed };
  }

  /** The role → relative-path map the evidence providers resolve targets from. */
  async pathRoles(subjectId: string): Promise<Record<string, string>> {
    const { row } = await this.getWebOrigin(subjectId);
    return parseEvaluationTargetPaths(row.targetPaths);
  }

  /** The web-origin branch of a subject's material (ADR-074 D1). */
  async detail(subjectId: string): Promise<SecurityEvaluationWebOriginMaterialDto> {
    const { row, subject } = await this.getWebOrigin(subjectId);
    const verificationStatus = row.verificationStatus as SecurityEvaluationWebOriginVerificationStatus;
    const pending = verificationStatus === "PENDING" || verificationStatus === "FAILED";
    return {
      kind: SECURITY_EVALUATION_SUBJECT_KIND_WEB_ORIGIN,
      targetPaths: parseEvaluationTargetPaths(row.targetPaths),
      verificationStatus,
      verificationMethod: row.verificationMethod as SecurityEvaluationWebOriginVerificationMethod | null,
      verification: pending ? buildVerification(subject.subjectKey, row.verificationToken) : null,
      verificationFailureCount: row.verificationFailureCount,
      verifiedAt: row.verifiedAt,
      lastVerifiedAt: row.lastVerifiedAt,
      isActive: row.isActive,
    };
  }

  private async getWebOrigin(subjectId: string) {
    const row = await this.prisma.securityEvaluationWebOrigin.findUnique({ where: { subjectId } });
    if (!row) throw new NotFoundException(`Security evaluation web origin ${subjectId} not found`);
    const subject = await this.prisma.evaluationSubject.findUnique({
      where: { id: subjectId },
      select: { subjectKey: true, displayName: true },
    });
    if (!subject) throw new NotFoundException(`Evaluation subject ${subjectId} not found`);
    return { row, subject };
  }

  private async matchesPublishedToken(
    fetch: VerificationFetchAccess,
    origin: string,
    method: SecurityEvaluationWebOriginVerificationMethod,
    token: string,
  ): Promise<boolean> {
    const host = new URL(origin).hostname;
    try {
      if (method === "DNS_TXT") {
        const values = await fetch.lookupTxt(`${SECURITY_EVALUATION_WEB_ORIGIN_DNS_TXT_NAME_PREFIX}.${host}`);
        return values.some(
          (value) => value.trim() === `${SECURITY_EVALUATION_WEB_ORIGIN_DNS_TXT_VALUE_PREFIX}${token}`,
        );
      }
      const body = await fetch.fetchText(`https://${host}${SECURITY_EVALUATION_WEB_ORIGIN_WELL_KNOWN_PATH}`);
      return body.trim() === token;
    } catch {
      return false;
    }
  }

  private generateToken(): string {
    return randomBytes(this.tokenBytes).toString("base64url");
  }
}

/**
 * Canonical origin (RFC 6454): lowercase scheme/host, IDN as punycode without a
 * trailing dot, default ports omitted, no trailing slash (ADR-066 §1). Paths,
 * queries and fragments are rejected — path-level targets belong to
 * `targetPaths`, not to the subject identity.
 */
export function normalizeWebOrigin(input: string): string {
  const trimmed = input.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new BadRequestException(`Invalid web origin '${input}'.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BadRequestException(`Web origin '${input}' must use http or https.`);
  }
  if (url.username || url.password) {
    throw new BadRequestException(`Web origin '${input}' must not carry credentials.`);
  }
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
    throw new BadRequestException(`Web origin '${input}' must not carry a path, query or fragment.`);
  }
  const hostname = url.hostname.replace(/\.$/, "");
  if (!hostname) {
    throw new BadRequestException(`Web origin '${input}' has no host.`);
  }
  return `${url.protocol}//${hostname}${url.port ? `:${url.port}` : ""}`;
}

/** A relative path on the origin stays well inside a single `Location`-style segment. */
const TARGET_PATH_MAX_LENGTH = 255;

/**
 * Validate a path role → relative path map. Roles come from the module's closed
 * vocabulary; a path must be absolute on the origin and bounded in length, since
 * it is later appended to the origin verbatim.
 */
export function normalizeTargetPaths(input?: Record<string, string>): Record<string, string> {
  if (!input) return {};
  const normalized: Record<string, string> = {};
  for (const [role, value] of Object.entries(input)) {
    if (!(SECURITY_EVALUATION_WEB_ORIGIN_PATH_ROLES as readonly string[]).includes(role)) {
      throw new BadRequestException(
        `Unknown target path role '${role}'; expected one of ${SECURITY_EVALUATION_WEB_ORIGIN_PATH_ROLES.join(", ")}.`,
      );
    }
    const path = value.trim();
    if (!path.startsWith("/") || path.startsWith("//")) {
      throw new BadRequestException(`Target path for '${role}' must be an absolute path on the origin.`);
    }
    if (path.length > TARGET_PATH_MAX_LENGTH) {
      throw new BadRequestException(`Target path for '${role}' must be at most ${TARGET_PATH_MAX_LENGTH} characters.`);
    }
    normalized[role] = path;
  }
  return normalized;
}

function buildVerification(origin: string, token: string): WebOriginVerificationDto {
  const host = new URL(origin).hostname;
  return {
    token,
    dnsTxt: {
      name: `${SECURITY_EVALUATION_WEB_ORIGIN_DNS_TXT_NAME_PREFIX}.${host}`,
      value: `${SECURITY_EVALUATION_WEB_ORIGIN_DNS_TXT_VALUE_PREFIX}${token}`,
    },
    wellKnown: { url: `https://${host}${SECURITY_EVALUATION_WEB_ORIGIN_WELL_KNOWN_PATH}` },
  };
}

function toVerificationCheckResponse(
  subjectId: string,
  origin: string,
  row: {
    verificationStatus: string;
    verifiedAt: Date | null;
    lastVerifiedAt: Date | null;
    verificationFailureCount: number;
  },
): WebOriginVerificationCheckResponseDto {
  return {
    subjectId,
    origin,
    status: row.verificationStatus as SecurityEvaluationWebOriginVerificationStatus,
    verifiedAt: row.verifiedAt,
    lastVerifiedAt: row.lastVerifiedAt,
    consecutiveFailures: row.verificationFailureCount,
  };
}
