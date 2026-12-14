import type { PenetrationTestingLevel } from "../penetration-testing.constants";

/**
 * PENETRATION_TESTING_RUNNER_CAPABILITY — the levels this deployment can
 * actually execute (ADR-082).
 *
 * Capability is a deployment fact (which engines the runner image ships), not a
 * per-target setting, so it never reaches the configuration table or a run
 * snapshot. The host binds this port from its own configuration; an unbound or
 * empty declaration means no level is executable, which is the fail-closed
 * default: the gate refuses before a run is opened instead of showing
 * "ready" and failing inside the runner.
 */
export const PENETRATION_TESTING_RUNNER_CAPABILITY = "PENETRATION_TESTING_RUNNER_CAPABILITY";

export interface PenetrationTestingRunnerCapability {
  /** Read at admission time so a restart is enough to change the declaration. */
  levels(): readonly PenetrationTestingLevel[];
}
