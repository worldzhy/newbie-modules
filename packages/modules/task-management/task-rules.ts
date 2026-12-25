import { TaskStatus } from "@generated/prisma/enums";
import type { CreateTaskItemDto } from "./task.dto";

export interface Operator {
  /** TaskActor row id of the operator, when the host resolved one. */
  actorId?: string;
  displayName?: string;
  /** Acting user; required when a write needs the plan-override authority. */
  userId?: string;
}

/** Declared change impact of a task; `designReviewRequired` is derived from it. */
export interface ChangeImpact {
  repos?: string[];
  touchesSchema?: boolean;
  touchesContracts?: boolean;
  irreversible?: boolean;
}

/** Origin discussion a task was created from, kept for clarification lookups. */
export interface OriginReference {
  chatId?: string;
  messageId?: string;
}

/** Requirement-review summary written during the discussion stage. */
export interface RequirementReview {
  reportUrl?: string;
  contradictionCount?: number;
  coveredCount?: number;
  suggestionCount?: number;
  uncoveredCount?: number;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  projectId: string;
  status?: TaskStatus;
  assigneeId?: string;
  creatorId?: string;
  parentId?: string;
  designReference?: string;
  acceptanceCriteria?: string;
  allowedPaths?: string[];
  changeImpact?: ChangeImpact;
  prerequisiteTaskIds?: string[];
  originReference?: OriginReference;
  blockedReason?: string;
  designReferenceJustification?: string;
  requirementReview?: RequirementReview;
}

export interface CreateTasksBatchInput {
  projectId: string;
  creatorId?: string;
  tasks: CreateTaskItemDto[];
}

export interface ListTasksFilter {
  projectId: string;
  status?: TaskStatus;
  keyword?: string;
  assigneeName?: string;
  includeCompleted?: boolean;
  skip?: number;
  take?: number;
}

const TASK_STATUS_TRANSITIONS: Readonly<Record<TaskStatus, ReadonlySet<TaskStatus>>> = {
  [TaskStatus.PENDING]: new Set([TaskStatus.DEVELOPING, TaskStatus.BLOCKED, TaskStatus.CANCELLED]),
  [TaskStatus.BLOCKED]: new Set([TaskStatus.DEVELOPING, TaskStatus.CANCELLED]),
  [TaskStatus.DEVELOPING]: new Set([TaskStatus.TESTING, TaskStatus.BLOCKED, TaskStatus.CANCELLED]),
  [TaskStatus.TESTING]: new Set([TaskStatus.DEVELOPING, TaskStatus.MERGED, TaskStatus.BLOCKED, TaskStatus.CANCELLED]),
  [TaskStatus.MERGED]: new Set([TaskStatus.DEVELOPING, TaskStatus.DEPLOYED, TaskStatus.BLOCKED, TaskStatus.CANCELLED]),
  [TaskStatus.DEPLOYED]: new Set([
    TaskStatus.DEVELOPING,
    TaskStatus.BLOCKED,
    TaskStatus.COMPLETED,
    TaskStatus.CANCELLED,
  ]),
  [TaskStatus.COMPLETED]: new Set<TaskStatus>(),
  [TaskStatus.CANCELLED]: new Set<TaskStatus>(),
};

/**
 * Whether a status update is allowed. An unchanged status is a no-op rather
 * than a transition, so it is permitted for every state.
 */
export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return from === to || TASK_STATUS_TRANSITIONS[from].has(to);
}

/** Upper bound on declared path globs; more than this requires design review. */
export const MAX_ALLOWED_PATHS = 20;

/**
 * Whether a task needs a design review (ADR-054 D3). It is a pure function of
 * the declared change impact and the allowed path globs; callers never supply
 * it. Any single signal is enough:
 *
 * - the task spans several repositories;
 * - it touches the prisma schema or a cross-module contract;
 * - it is irreversible;
 * - it declares more than {@link MAX_ALLOWED_PATHS} allowed path globs.
 */
export function deriveDesignReviewRequired(
  changeImpact: ChangeImpact | null | undefined,
  allowedPaths: readonly string[],
): boolean {
  return (
    (changeImpact?.repos?.length ?? 0) > 1 ||
    changeImpact?.touchesSchema === true ||
    changeImpact?.touchesContracts === true ||
    changeImpact?.irreversible === true ||
    allowedPaths.length > MAX_ALLOWED_PATHS
  );
}

/** Facts gate 1 checks before a task may enter DEVELOPING (ADR-054 D4). */
export interface AdmissionInput {
  acceptanceCriteria?: string | null;
  parentId?: string | null;
  designReference?: string | null;
  designReviewRequired: boolean;
  allowedPaths: readonly string[];
  prerequisites: readonly string[];
  /** Status per prerequisite; a missing key means the prerequisite does not exist. */
  prerequisiteStatuses: ReadonlyMap<string, TaskStatus>;
}

export interface AdmissionVerdict {
  admitted: boolean;
  violations: string[];
}

/**
 * Host-independent half of gate 1 (ADR-054 D4): acceptance criteria, parent
 * state, prerequisite completion, plan shape, and `designReference` presence
 * when the derived plan requires a design review. `designReference`
 * resolvability and repo relevance need the workspace documents, so the host
 * prefilter checks them; this function only covers what the task record alone
 * can decide.
 */
export function evaluateAdmission(input: AdmissionInput): AdmissionVerdict {
  const violations: string[] = [];

  if (!input.acceptanceCriteria?.trim()) {
    violations.push("acceptanceCriteria is required before a task can start");
  }
  if (input.parentId) {
    violations.push("a design-unit task (parentId set) cannot start");
  }
  if (input.designReviewRequired && !input.designReference?.trim()) {
    violations.push("designReference is required when the task requires a design review");
  }
  if (input.allowedPaths.length === 0) {
    violations.push("allowedPaths is empty; declare the allowed path globs");
  } else if (input.allowedPaths.length > MAX_ALLOWED_PATHS) {
    violations.push(`allowedPaths has ${input.allowedPaths.length} entries; at most ${MAX_ALLOWED_PATHS} are allowed`);
  }
  for (const prerequisiteId of input.prerequisites) {
    const status = input.prerequisiteStatuses.get(prerequisiteId);
    if (!status) {
      violations.push(`prerequisite task ${prerequisiteId} does not exist`);
    } else if (status !== TaskStatus.COMPLETED) {
      violations.push(`prerequisite task ${prerequisiteId} is ${status}, not COMPLETED`);
    }
  }

  return { admitted: violations.length === 0, violations };
}

/**
 * Whether a plan edit needs the human override channel. `changeImpact`,
 * `allowedPaths` and the derived `designReviewRequired` freeze when the task
 * starts (ADR-054 D3). This record-level check only says *whether* the channel
 * is needed; `requiresPlanOverrideAuthority` and the service decide *who* holds
 * it.
 */
export function planEditRequiresOverride(planFrozenAt: Date | null | undefined, touchesPlan: boolean): boolean {
  return planFrozenAt != null && touchesPlan;
}

/**
 * Virtual permission resource for the human-only override channel (ADR-054 D3:
 * "only a human may override, the agent has no write permission"). No route
 * decorator uses it; the service asks for `TaskPlanOverride:Update` directly.
 */
export const TASK_PLAN_OVERRIDE_RESOURCE = "TaskPlanOverride";

/**
 * Whether a write needs `TaskPlanOverride:Update`: a frozen plan edit, or a
 * non-empty `designReferenceJustification`, which is the human escape hatch
 * that skips the gate-1 design checks (ADR-054 D4). `Task:Update` alone is not
 * enough, otherwise the executor could waive the gate it has to obey.
 */
export function requiresPlanOverrideAuthority(
  planFrozenAt: Date | null | undefined,
  touchesPlan: boolean,
  justification: { incoming?: string; stored?: string | null },
): boolean {
  if (planEditRequiresOverride(planFrozenAt, touchesPlan)) return true;
  const incoming = justification.incoming?.trim();
  return Boolean(incoming) && incoming !== justification.stored?.trim();
}

/** `blockedReason` prefix that tells a human which gate stopped the task. */
export function formatGateOneBlock(violations: readonly string[]): string {
  return `gate 1: ${violations.join("; ")}`;
}
