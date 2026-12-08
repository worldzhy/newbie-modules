import { WorkEvaluationPhaseBudget } from "./work-evaluation-judgment.prompt";
import type { WorkEvaluationWindow } from "./work-evaluation-window";

/** Config contract violation on a runConfig key this feature owns. */
export class WorkEvaluationRunConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkEvaluationRunConfigError";
  }
}

/** Read the immutable calendar-window snapshot written during run admission. */
export function readWindow(runConfig: Record<string, unknown> | null | undefined): WorkEvaluationWindow | null {
  const value = runConfig?.window;
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new WorkEvaluationRunConfigError('run config "window" must be an object');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.key !== "string" || !record.key.trim()) {
    throw new WorkEvaluationRunConfigError('run config "window.key" must be a non-empty string');
  }
  if (typeof record.start !== "string" || typeof record.end !== "string") {
    throw new WorkEvaluationRunConfigError('run config "window.start" and "window.end" must be ISO strings');
  }
  const start = new Date(record.start);
  const end = new Date(record.end);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start.getTime() >= end.getTime()) {
    throw new WorkEvaluationRunConfigError('run config "window" must have valid start < end timestamps');
  }
  return { key: record.key, start, end };
}

export function requireWindow(runConfig: Record<string, unknown> | null | undefined): WorkEvaluationWindow {
  const window = readWindow(runConfig);
  if (!window) {
    throw new WorkEvaluationRunConfigError(
      'run config "window" is required: open work-evaluation runs through settings',
    );
  }
  return window;
}

/** runConfig.modelScope picks the llm scope this run judges with (ADR-023). */
export function readScopeOverride(runConfig: Record<string, unknown> | null): string | undefined {
  const scope = runConfig?.modelScope;
  if (scope === undefined || scope === null) return undefined;
  if (typeof scope !== "string" || !scope.trim()) {
    throw new WorkEvaluationRunConfigError('run config "modelScope" must be a non-empty string');
  }
  return scope;
}

/** runConfig.budget overrides per-phase token budgets (small knobs only). */
export function readBudgetOverride(runConfig: Record<string, unknown> | null): Partial<WorkEvaluationPhaseBudget> {
  const budget = runConfig?.budget;
  if (budget === undefined || budget === null) return {};
  if (typeof budget !== "object" || Array.isArray(budget)) {
    throw new WorkEvaluationRunConfigError('run config "budget" must be an object keyed by phase');
  }
  const record = budget as Record<string, unknown>;
  const override: Partial<WorkEvaluationPhaseBudget> = {};
  for (const phase of ["advocate", "skeptic", "synthesis"] as const) {
    const value = record[phase];
    if (value === undefined || value === null) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new WorkEvaluationRunConfigError(`run config "budget.${phase}" must be a positive finite number`);
    }
    override[phase] = value;
  }
  return override;
}
