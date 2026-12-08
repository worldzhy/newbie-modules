import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@generated/prisma/client";
import { CommonListResponseDto } from "@devbie/newbie/common.dto";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import {
  ListDeveloperEvaluationDeclaredDocumentsRequestDto,
  ListDeveloperEvaluationSessionsRequestDto,
  ListDeveloperEvaluationWorkspacesRequestDto,
  DeveloperEvaluationDeclaredDocumentDto,
  DeveloperEvaluationDeclaredDocumentResponseDto,
  DeveloperEvaluationSessionDto,
  DeveloperEvaluationSessionResponseDto,
  DeveloperEvaluationWorkspaceDto,
} from "./developer-evaluation.dto";

/**
 * DeveloperEvaluationEvidenceService — the reported material flow (ADR-024).
 *
 * Evaluatee identity is not part of any ingest payload: the installation token
 * resolves to exactly one evaluatee and every write takes that id as an
 * explicit parameter. The service never adjudicates the company/personal
 * workspace split — it only stores what the member declared.
 */
@Injectable()
export class DeveloperEvaluationEvidenceService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every read must name an evaluatee. An absent id would otherwise widen the
   * query to every member's evidence, so it is rejected rather than defaulted.
   */
  private evaluateeId(query: { developerId?: string }): string {
    const developerId = query.developerId;
    if (!developerId) {
      throw new BadRequestException("developerId is required for evidence reads.");
    }
    return developerId;
  }

  // --- Reported workspaces ------------------------------------------------

  /**
   * Upsert a workspace report. Called by the evidence ingest path only — the
   * workspace split is self-declared by the member and never adjudicated here.
   */
  async reportWorkspace(developerId: string, installationId: string, input: DeveloperEvaluationWorkspaceDto) {
    return this.prisma.developerEvaluationWorkspace.upsert({
      where: {
        developerId_workspaceKey: {
          developerId,
          workspaceKey: input.workspaceKey,
        },
      },
      create: {
        developerId,
        workspaceKey: input.workspaceKey,
        rootPath: input.rootPath,
        installationId,
        reportedAt: new Date(),
      },
      update: {
        rootPath: input.rootPath,
        installationId,
        reportedAt: new Date(),
      },
    });
  }

  async listWorkspaces(query: ListDeveloperEvaluationWorkspacesRequestDto) {
    const developerId = this.evaluateeId(query);
    return this.prisma.developerEvaluationWorkspace.findMany({
      where: { developerId },
      orderBy: { reportedAt: "desc" },
    });
  }

  // --- Collected sessions --------------------------------------------------

  /** Store original timestamps only; evaluation windows are applied at read time. */
  async reportSessions(developerId: string, inputs: Omit<DeveloperEvaluationSessionDto, "messages">[]) {
    return Promise.all(inputs.map((input) => this.upsertSessionIndex(developerId, input)));
  }

  /** Upsert one session index row, keyed by (developerId, externalSessionId). */
  private async upsertSessionIndex(developerId: string, input: Omit<DeveloperEvaluationSessionDto, "messages">) {
    return this.prisma.developerEvaluationSession.upsert({
      where: {
        developerId_externalSessionId: {
          developerId,
          externalSessionId: input.externalSessionId,
        },
      },
      create: {
        developerId,
        workspaceKey: input.workspaceKey,
        externalSessionId: input.externalSessionId,
        transcriptSource: input.transcriptSource ?? "claude",
        modelId: input.modelId ?? "",
        turnCount: input.turnCount,
        messageCount: input.messageCount,
        toolCallCount: input.toolCallCount,
        toolNames: input.toolNames,
        touchedFiles: input.touchedFiles,
        durationMs: input.durationMs,
        startedAt: input.startedAt,
        endedAt: input.endedAt,
      },
      update: {
        workspaceKey: input.workspaceKey,
        transcriptSource: input.transcriptSource ?? "claude",
        modelId: input.modelId ?? "",
        turnCount: input.turnCount,
        messageCount: input.messageCount,
        toolCallCount: input.toolCallCount,
        toolNames: input.toolNames,
        touchedFiles: input.touchedFiles,
        durationMs: input.durationMs,
        startedAt: input.startedAt,
        endedAt: input.endedAt,
      },
    });
  }

  async listSessions(
    query: ListDeveloperEvaluationSessionsRequestDto,
  ): Promise<CommonListResponseDto<DeveloperEvaluationSessionResponseDto>> {
    const developerId = this.evaluateeId(query);
    return this.prisma.findManyInManyPages({
      model: Prisma.ModelName.DeveloperEvaluationSession,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: {
        where: {
          developerId,
          ...(query.startedAtFrom || query.startedAtTo
            ? {
                startedAt: {
                  ...(query.startedAtFrom ? { gte: query.startedAtFrom } : {}),
                  ...(query.startedAtTo ? { lt: query.startedAtTo } : {}),
                },
              }
            : {}),
        },
        orderBy: [{ startedAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          developerId: true,
          externalSessionId: true,
          workspaceKey: true,
          modelId: true,
          transcriptSource: true,
          turnCount: true,
          messageCount: true,
          toolCallCount: true,
          toolNames: true,
          touchedFiles: true,
          durationMs: true,
          startedAt: true,
          endedAt: true,
        },
      },
    });
  }

  // --- Declared documents --------------------------------------------------
  /** Upsert a declared work artifact reported by the installation agent. */
  async reportDocument(developerId: string, input: DeveloperEvaluationDeclaredDocumentDto) {
    return this.prisma.developerEvaluationDeclaredDocument.upsert({
      where: {
        developerId_workspaceKey_path: {
          developerId,
          workspaceKey: input.workspaceKey,
          path: input.path,
        },
      },
      create: {
        developerId,
        workspaceKey: input.workspaceKey,
        title: input.title,
        path: input.path,
        description: input.description,
        content: input.content,
        capturedAt: input.capturedAt,
      },
      update: {
        title: input.title,
        description: input.description,
        content: input.content,
        capturedAt: input.capturedAt,
      },
    });
  }

  async listDocuments(
    query: ListDeveloperEvaluationDeclaredDocumentsRequestDto,
  ): Promise<CommonListResponseDto<DeveloperEvaluationDeclaredDocumentResponseDto>> {
    const developerId = this.evaluateeId(query);
    return this.prisma.findManyInManyPages({
      model: Prisma.ModelName.DeveloperEvaluationDeclaredDocument,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: {
        where: {
          developerId,
          ...(query.capturedAtFrom || query.capturedAtTo
            ? {
                capturedAt: {
                  ...(query.capturedAtFrom ? { gte: query.capturedAtFrom } : {}),
                  ...(query.capturedAtTo ? { lt: query.capturedAtTo } : {}),
                },
              }
            : {}),
        },
        orderBy: { capturedAt: "desc" },
        select: {
          id: true,
          developerId: true,
          workspaceKey: true,
          title: true,
          path: true,
          description: true,
          capturedAt: true,
          createdAt: true,
        },
      },
    });
  }

  /**
   * Read one declared document. When `developerId` is provided the lookup
   * is bound to that evaluatee (`(developerId, id)`), so a document id
   * guessed from elsewhere resolves to nothing instead of another member's
   * content. Internal callers (the judgment tools) already pin the id to the
   * evaluation manifest and may omit it.
   */
  async getDocument(id: string, developerId?: string) {
    const document = await this.prisma.developerEvaluationDeclaredDocument.findFirst({
      where: { id, ...(developerId ? { developerId } : {}) },
    });
    if (!document) {
      throw new NotFoundException(`Declared document ${id} not found`);
    }
    return document;
  }
}
