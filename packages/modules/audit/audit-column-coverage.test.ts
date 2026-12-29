import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { AuditAction } from "./audit-log.service";

/**
 * Audit column coverage contract.
 *
 * Hardens a finding from the 2026-12 audit review: every existing row in the
 * audit table carried an empty `action`, and most emitters also left
 * `resourceType` / `resourceId` empty, because all three are optional on
 * `AuditLogRecordParams` and nothing required an emitter to fill them. The
 * console then rendered three permanently blank columns, so the trail answered
 * "which HTTP call happened" but not "what was done to what".
 *
 * Optional in the type, mandatory in practice: this contract scans the emitters
 * themselves and rejects a `record()` call that omits a column. Adding an
 * emitter to a covered module needs no change here; adding a column-less call
 * fails.
 *
 * Three checks run per call site:
 * 1. `action` — present and one of the finite AuditAction verbs, so the column
 *    stays aggregatable instead of collecting one-off phrasings.
 * 2. `resourceType` — present and spelled as a Prisma model name
 *    (`Prisma.ModelName.X`), so the column speaks the permission layer's
 *    resource vocabulary and a typo cannot invent a phantom resource.
 * 3. `resourceId` — present for a single-target event. A failed login has no
 *    resource at all (no session was minted), and an event spanning several
 *    rows (a bulk reorder) keeps its ids in `detail`; both must say so
 *    explicitly — the first by the event name, the second with an
 *    "audit: multi-target" comment. Silence is not an exemption.
 */

/**
 * Modules whose emitters this contract covers. A module that is not installed
 * in the host has no directory and contributes no emitters, so it is skipped;
 * the audit module itself always exists because this test ships with it.
 */
const EMITTER_MODULES = [
  "audit",
  "account",
  "oauth",
  "frontend-monitor",
  "backend-monitor",
  "developer-evaluation",
  "health",
  "heartbeat",
  "module-hub",
  "aws-secrets-manager",
  "security",
  "license",
];

/**
 * Call shapes that write a row: the audit service itself, and the structural
 * port the security module declares so it never imports the audit module.
 */
const RECORD_CALL_PATTERNS = [/auditLogService\.record\(/g, /audit\.recorder\.record\(/g];
/** `action: AuditAction.CREATE` — the direct form. */
const ACTION_KEY_PATTERN = /action:\s*AuditAction\.([A-Z][A-Z0-9_]*)/;
/** `action: "create"` — literal form, for ports that cannot import AuditAction. */
const ACTION_LITERAL_PATTERN = /action:\s*"([a-z]+)"/;
/** `action: SOME_MAP[event]` — a typed event→verb map declared in the same file. */
const ACTION_MAP_PATTERN = /action:\s*[A-Z][A-Z0-9_]*\[/;
/**
 * `resourceType: Prisma.ModelName.X` or a PascalCase literal. The literal form
 * exists for resources that live outside Postgres (an AWS secret, a runtime
 * skill name): the identity still starts uppercase so the column never mixes
 * kebab resource slugs with model names.
 */
const RESOURCE_TYPE_PATTERN = /resourceType:\s*(?:Prisma\.ModelName\.[A-Za-z0-9_]+|"[A-Z][A-Za-z0-9]*")/;
/** Every verb reference, validated even outside a record() call (maps, helpers). */
const ACTION_REFERENCE_PATTERN = /AuditAction\.([A-Z][A-Z0-9_]*)/g;
const RESOURCE_ID_PATTERN = /resourceId:/;
const LOGIN_FAILURE_PATTERN = /AuditEvent\.LOGIN_FAILED/;
const MULTI_TARGET_MARKER = /audit: multi-target/;
/**
 * File-level exemption for a generic port whose caller owns the resource
 * identity (it cannot know the model name).
 */
const RESOURCE_FROM_CALLER_MARKER = /audit: resource from caller/;
/** How far above a call its `audit: multi-target` marker may sit. */
const MARKER_LOOKBACK_CHARS = 400;

const MODULES_ROOT = join(__dirname, "..");

type RecordCall = {
  file: string;
  line: number;
  text: string;
  /** Source immediately preceding the call, searched for explicit exemptions. */
  preceding: string;
  /** The enclosing file declares that its caller owns the resource identity. */
  resourceFromCaller: boolean;
};

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

/**
 * Argument text of every audit write in `source`.
 * Parentheses inside string literals are skipped so a detail message such as
 * "role (builtin) deleted" cannot unbalance the scan.
 */
function recordCallTexts(source: string): { start: number; text: string }[] {
  const calls: { start: number; text: string }[] = [];
  for (const pattern of RECORD_CALL_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      const start = match.index;
      let index = start + match[0].length;
      let depth = 1;
      let quote: string | null = null;
      for (; index < source.length; index += 1) {
        const char = source[index];
        if (quote) {
          if (char === "\\") index += 1;
          else if (char === quote) quote = null;
          continue;
        }
        if (char === '"' || char === "'" || char === "`") {
          quote = char;
          continue;
        }
        if (char === "(") depth += 1;
        else if (char === ")") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      calls.push({ start, text: source.slice(start, index + 1) });
    }
  }
  return calls.sort((left, right) => left.start - right.start);
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/** Files whose every verb reference is validated, keyed by module-relative path. */
const ACTION_REFERENCES: { file: string; line: number; key: string }[] = [];

function collectRecordCalls(): RecordCall[] {
  const calls: RecordCall[] = [];
  for (const moduleDir of EMITTER_MODULES) {
    const dir = join(MODULES_ROOT, moduleDir);
    if (!existsSync(dir)) continue;
    for (const file of tsFiles(dir)) {
      const source = readFileSync(file, "utf8");
      const fileLabel = relative(MODULES_ROOT, file);
      for (const reference of source.matchAll(ACTION_REFERENCE_PATTERN)) {
        ACTION_REFERENCES.push({ file: fileLabel, line: lineOf(source, reference.index), key: reference[1] });
      }
      const resourceFromCaller = RESOURCE_FROM_CALLER_MARKER.test(source);
      for (const call of recordCallTexts(source)) {
        calls.push({
          file: fileLabel,
          line: lineOf(source, call.start),
          text: call.text,
          preceding: source.slice(Math.max(0, call.start - MARKER_LOOKBACK_CHARS), call.start),
          resourceFromCaller,
        });
      }
    }
  }
  return calls;
}

const CALLS = collectRecordCalls();
const VERBS = new Set<string>(Object.keys(AuditAction));
const VERB_VALUES = new Set<string>(Object.values(AuditAction));

describe("audit column coverage contract", () => {
  it("finds the emitters it claims to cover", () => {
    assert.ok(
      existsSync(join(MODULES_ROOT, "audit", "audit-log.service.ts")),
      `the emitter root ${MODULES_ROOT} does not hold the audit module; the scan would read the wrong tree`,
    );
    assert.ok(
      CALLS.length > 0,
      `no audit write was found under ${EMITTER_MODULES.map((dir) => join(MODULES_ROOT, dir)).join(", ")}`,
    );
  });

  it("every verb reference names a member of the AuditAction set", () => {
    const violations = ACTION_REFERENCES.filter((reference) => !VERBS.has(reference.key)).map(
      (reference) =>
        `${reference.file}:${reference.line} references AuditAction.${reference.key}, which is not declared`,
    );

    assert.deepEqual(violations, [], `Known verbs: ${[...VERBS].join(", ")}.`);
  });

  it("every audit row declares an action from the finite verb set", () => {
    const violations = CALLS.flatMap((call) => {
      const keyMatch = ACTION_KEY_PATTERN.exec(call.text);
      if (keyMatch) {
        return VERBS.has(keyMatch[1])
          ? []
          : [`${call.file}:${call.line} uses AuditAction.${keyMatch[1]}, which is not declared`];
      }
      const literalMatch = ACTION_LITERAL_PATTERN.exec(call.text);
      if (literalMatch) {
        return VERB_VALUES.has(literalMatch[1])
          ? []
          : [`${call.file}:${call.line} uses action "${literalMatch[1]}", which is not a declared verb`];
      }
      if (ACTION_MAP_PATTERN.test(call.text)) return [];
      return [`${call.file}:${call.line} passes no action (AuditAction.<VERB>, a verb literal, or an event→verb map)`];
    });

    assert.deepEqual(
      violations,
      [],
      `Every record() call must name the verb it audits. Known verbs: ${[...VERB_VALUES].join(", ")}.`,
    );
  });

  it("every audit row names its resource", () => {
    const violations = CALLS.filter(
      (call) =>
        !LOGIN_FAILURE_PATTERN.test(call.text) && !call.resourceFromCaller && !RESOURCE_TYPE_PATTERN.test(call.text),
    ).map(
      (call) =>
        `${call.file}:${call.line} passes no resourceType — use Prisma.ModelName.<MODEL>, or a PascalCase ` +
        `identity literal when the resource lives outside Postgres (only a failed login may omit it)`,
    );

    assert.deepEqual(violations, []);
  });

  it("every single-target audit row carries a resource id", () => {
    const violations = CALLS.filter(
      (call) =>
        !LOGIN_FAILURE_PATTERN.test(call.text) &&
        !RESOURCE_ID_PATTERN.test(call.text) &&
        !MULTI_TARGET_MARKER.test(call.preceding),
    ).map(
      (call) =>
        `${call.file}:${call.line} passes no resourceId — pass the affected row's id, or mark the call ` +
        `with an "audit: multi-target" comment when it spans several rows`,
    );

    assert.deepEqual(violations, []);
  });
});
