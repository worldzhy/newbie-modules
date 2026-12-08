import { Injectable } from "@nestjs/common";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { CriteriaProvider, CriteriaSelection } from "@modules/evaluation/ports/criteria.provider";
import { EvaluationSubjectRef } from "@modules/evaluation/ports/evaluation.contracts";
import { DEVELOPER_EVALUATION_SUBJECT_KIND } from "./developer-evaluation.constants";

/** Select the latest published developer Rubric deterministically at run admission (ADR-087). */
@Injectable()
export class DeveloperEvaluationCriteriaProvider implements CriteriaProvider {
  constructor(private readonly prisma: PrismaService) {}

  getLatestPublishedVersion() {
    return this.prisma.evaluationRuleSetVersion.findFirst({
      where: { subjectKind: DEVELOPER_EVALUATION_SUBJECT_KIND, publishedAt: { not: null } },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    });
  }

  async selectVersion(
    _subject: EvaluationSubjectRef,
    _runConfig?: Record<string, unknown> | null,
  ): Promise<CriteriaSelection | null> {
    const version = await this.getLatestPublishedVersion();
    return version ? { standardKey: version.standardKey, version: version.version } : null;
  }
}
