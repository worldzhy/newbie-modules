import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { EvaluationSubjectService, ListEvaluationSubjectsInput } from "@modules/evaluation/evaluation-subject.service";

import { WORK_EVALUATION_SUBJECT_KIND, WORK_EVALUATION_SUBJECT_TYPE } from "./work-evaluation.constants";

@Injectable()
export class WorkEvaluationSubjectService {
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
      subjectType: WORK_EVALUATION_SUBJECT_TYPE,
      kind: WORK_EVALUATION_SUBJECT_KIND,
      subjectKey: user.id,
      displayName: user.name ?? user.email ?? user.id,
    });
  }

  listSubjects(query: Omit<ListEvaluationSubjectsInput, "subjectType" | "kind">) {
    return this.subjects.listSubjects({
      ...query,
      subjectType: WORK_EVALUATION_SUBJECT_TYPE,
      kind: WORK_EVALUATION_SUBJECT_KIND,
    });
  }
}
