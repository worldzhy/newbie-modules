# newbie.penetration-testing

Active security testing of one registered web target, packaged as four
intensities over one execution scope (ADR-075, ADR-078, ADR-082). The module
performs no I/O itself: resolution, SSRF checks, containers, egress and cleanup
belong to the host ports below.

## Levels

| Level | standardKey            | Criteria version | What it proves                                        |
| ----- | ---------------------- | ---------------- | ----------------------------------------------------- |
| L1    | `attack-surface`       | v1               | declared services, certificates, TLS posture          |
| L2    | `vulnerability-scan`   | v2               | misconfigurations, components, injection candidates   |
| L3    | `exploit-verification` | v1               | one admitted finding is actually exploitable          |
| L4    | `destructive-testing`  | v1               | one fixed playbook changes and restores a test object |

A version identifies one key's content, so a content change bumps that key alone
(ADR-088). The subject kind is `web-target`, owned through `subjectType`
`penetration-testing`.

## Tables

| Table                             | Owns                                                                                               |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| `PenetrationTestingTarget`        | declared material (origin, ports, path roles, environment), ownership token and verification state |
| `PenetrationTestingConfiguration` | the target's execution scope: `allowedCidrs`, optional daily L4 window                             |
| `PenetrationTestingTestObject`    | the disposable object an L4 playbook may destroy                                                   |
| `PenetrationTestingExecution`     | the execution audit row: what was touched, when, with what outcome                                 |

Runs, results and findings are the evaluation skeleton's rows; this module reads
and writes them through `@modules/evaluation`.

## Ports

| Port                                            | Implemented by the host, consumed here as                   |
| ----------------------------------------------- | ----------------------------------------------------------- |
| `PENETRATION_TESTING_SCANNER_ACCESS`            | L1–L3 scan → engine-neutral observations and findings       |
| `PENETRATION_TESTING_DESTRUCTIVE_ACTION_ACCESS` | L4 playbook → before/after state, cleanup report            |
| `PENETRATION_TESTING_VERIFICATION_ACCESS`       | ownership-token probe (DNS TXT, then `.well-known`)         |
| `PENETRATION_TESTING_RUNNER_CAPABILITY`         | which levels and L3 attack classes this deployment executes |

Unbound ports fail closed: a missing scanner or action port throws instead of
returning an empty "clean" collection, and a missing capability port executes no
level. Value shapes shared with the host live in
`ports/penetration-testing.contracts.ts`.

## HTTP surface

`penetration-testing/targets` (register, patch, delete, list, read),
`.../targets/:subjectId/verification` (challenge, check), `.../verification-bypass`,
`.../targets/:subjectId/configuration` (read scope plus per-level readiness,
replace scope), `test-objects` (register, list), `playbooks`, `runs` (dispatch,
list, read, stop), `findings`, `results`, `executions` (list, read by
`auditId`). Every route declares one atomic permission; readiness and dispatch
share the same pure gate.

## Admission invariants

`evaluatePenetrationTestingGate` is the only admission implementation, used by
settings readiness, run admission and execution revalidation:

- the target is active, not revoked, and verified unless the bypass is on;
- an execution scope exists, and this deployment's runner declares the level;
- L3 needs a finding on the subject, an attack class the module knows **and the
  runner implements**, a class its criterion maps to, and a frozen location that
  sits on the target's own host and port;
- L4 needs a non-production target, a saved window covering now, a known
  playbook with a usable test object, and no unfinished recovery: a failed
  cleanup or an L4 execution row that never reached a terminal write keeps L4
  paused until the scope is saved again.

The frozen snapshot is what executes: admission does not read the current scope
back, and execution does not read the finding row again (ADR-085 D5).

## Execution audit

The row is written inside `collect`, immediately after the executor returns, and
`finish` writes the outcome the executor reported. Stopping a run cancels the
run row only — it never rewrites what the execution actually did (ADR-087). The
row is bound to its run through the `auditId` the run itself carries, so two
concurrent dispatches can never attribute one execution to the other.

## Tests

The module's tests import `@generated/prisma/client`, which only an assembled
host has, so they run in a consumer checkout rather than in this registry:

```sh
find src/modules/penetration-testing -name '*.test.ts' -print0 | xargs -0 node --import tsx --test
npx tsc --noEmit
```

`npm run format:check` in this repository is the pre-commit gate.
