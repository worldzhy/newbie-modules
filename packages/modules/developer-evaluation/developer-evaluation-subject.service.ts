import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { EvaluationSubjectService, ListEvaluationSubjectsInput } from "@modules/evaluation/evaluation-subject.service";

import { DEVELOPER_EVALUATION_SUBJECT_KIND, DEVELOPER_EVALUATION_SUBJECT_TYPE } from "./developer-evaluation.constants";

@Injectable()
export class DeveloperEvaluationSubjectService {
  constructor(
    private readonly subjects: EvaluationSubjectService,
    private readonly prisma: PrismaService,
  ) {}

  /** Register a member without opening an evaluation run. */
  async registerMember(developerId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: developerId },
      select: { id: true, name: true, email: true },
    });
    if (!user) throw new NotFoundException(`User ${developerId} not found`);

    return this.subjects.createSubject({
      subjectType: DEVELOPER_EVALUATION_SUBJECT_TYPE,
      kind: DEVELOPER_EVALUATION_SUBJECT_KIND,
      subjectKey: user.id,
      displayName: user.name ?? user.email ?? user.id,
    });
  }

  listSubjects(query: Omit<ListEvaluationSubjectsInput, "subjectType" | "kind">) {
    return this.subjects.listSubjects({
      ...query,
      subjectType: DEVELOPER_EVALUATION_SUBJECT_TYPE,
      kind: DEVELOPER_EVALUATION_SUBJECT_KIND,
    });
  }
}
