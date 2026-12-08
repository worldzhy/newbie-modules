import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { EvaluationCriteriaService } from "@modules/evaluation/evaluation-criteria.service";
import { WorkEvaluationCriteriaProvider } from "./work-evaluation-criteria.provider";
import {
  UpdateWorkEvaluationHomeGroundRequestDto,
  UpdateWorkEvaluationSettingsRequestDto,
} from "./work-evaluation.dto";
import { previousCompleteWindow } from "./work-evaluation-window";

const SETTINGS_ID = "default";

/** Cadence settings and persistent per-member home-ground declarations (ADR-087). */
@Injectable()
export class WorkEvaluationSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly criteriaProvider: WorkEvaluationCriteriaProvider,
    private readonly criteria: EvaluationCriteriaService,
  ) {}

  async getSettings(now = new Date()) {
    const settings = await this.prisma.workEvaluationSettings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID },
      update: {},
    });
    return { cadence: settings.cadence, window: previousCompleteWindow(settings.cadence, now) };
  }

  async updateSettings(input: UpdateWorkEvaluationSettingsRequestDto, now = new Date()) {
    const settings = await this.prisma.workEvaluationSettings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, cadence: input.cadence },
      update: { cadence: input.cadence },
    });
    return { cadence: settings.cadence, window: previousCompleteWindow(settings.cadence, now) };
  }

  /** Declare context against the same latest published Rubric used by run admission. */
  async declareHomeGround(input: UpdateWorkEvaluationHomeGroundRequestDto) {
    const version = await this.criteriaProvider.getLatestPublishedVersion();
    if (!version) throw new ConflictException('No published criteria version exists for kind "developer"');
    const criteria = await this.criteria.listCriteria(version.id);
    const knownKeys = new Set(criteria.map((criterion) => criterion.criterionKey));
    const unknown = input.homeCriteria.filter((key) => !knownKeys.has(key));
    if (unknown.length > 0) {
      throw new BadRequestException(
        `homeCriteria must reference criterion keys of latest published criteria version ${version.id}: ${unknown.join(", ")}`,
      );
    }
    return this.prisma.workEvaluationHomeGround.upsert({
      where: { developerId: input.developerId },
      create: { developerId: input.developerId, homeCriteria: input.homeCriteria },
      update: { homeCriteria: input.homeCriteria, declaredAt: new Date() },
    });
  }

  async getHomeGround(developerId: string) {
    const homeGround = await this.prisma.workEvaluationHomeGround.findUnique({ where: { developerId } });
    if (!homeGround) throw new NotFoundException(`Home ground for evaluatee ${developerId} not found`);
    return homeGround;
  }
}
