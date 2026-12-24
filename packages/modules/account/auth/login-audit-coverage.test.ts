import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Login audit coverage contract.
 *
 * Hardens a finding from the 2026-10 audit review: WeChat login had zero
 * audit instrumentation (neither success nor failure), and the Lark OAuth
 * INACTIVE branch silently skipped the failure audit while the equivalent
 * Google OAuth branch was covered. Both were only caught by manual code
 * reading, not by any test, which is exactly the gap this contract closes.
 *
 * Adding a new login channel must add its file to LOGIN_ENTRY_FILES below;
 * that is the intended, reviewable way to extend this contract (see
 * worldzhy-knowledge memory/user_profile.md, "engineering governance").
 *
 * Three checks run per file:
 * 1. Rejection coverage — every rejection of an *already identified* account
 *    (UnauthorizedException/BadRequestException/ForbiddenException/NewbieException/NotFoundException) must have a
 *    `recordLoginFailure`/`auditLogService.record` call within a few lines
 *    above it. A rejection that happens before any identity is resolved
 *    (e.g. an OAuth handshake returning no profile) is exempt, but only
 *    when the surrounding code says so explicitly via a comment containing
 *    "handshake" or "audit: not required" — silence is not an exemption.
 * 2. Success coverage — the declared direct-mint file(s) in DIRECT_MINT_FILES
 *    must actually mint a session and record `AuditEvent.LOGIN` right after it;
 *    every other entry file must not mint directly. An undeclared mint fails
 *    the contract instead of silently skipping checks 2-3 (R34-05).
 * 3. TOTP gate coverage — each direct mint must be preceded by the
 *    account-level TOTP gate (`evaluateLoginMfaGate`, ADR-007), so enabling
 *    TOTP protects every login channel, not just the ones routed through the
 *    shared AuthService.login().
 *
 * A fourth check pins the shared-issuance structure: out-of-band identity
 * channels (Lark OAuth, WeChat mini-program) must not mint sessions directly
 * at all — they route through AuthService.issueLoginSession() so the TOTP
 * gate, rate-limit reset, refresh-token transport and LOGIN audit cannot
 * drift per channel again (the 2026-10 review found Lark/WeChat each running
 * a private issuance path behind checks 2-3).
 */

const AUTH_DIR = __dirname;

const LOGIN_ENTRY_FILES = [
  "auth.service.ts",
  "strategies/password.strategy.ts",
  "strategies/verification-code.strategy.ts",
  "strategies/google.strategy.ts",
  "lark/lark-auth.service.ts",
  "nightwatch/nightwatch-auth.service.ts",
  "wechat/auth.service.ts",
  "login-by-approved-subnet.controller.ts",
  "login-by-totp.controller.ts",
  "strategies/refresh-token.strategy.ts",
];

const REJECTION_PATTERN =
  /throw (new (UnauthorizedException|BadRequestException|ForbiddenException|NewbieException|NotFoundException)|inactiveAccountError\(\))/;
const AUDIT_CALL_PATTERN = /recordLoginFailure\(|auditLogService\.record\(/;
const EXEMPTION_COMMENT_PATTERN = /handshake|audit: not required/i;
const LOOKBACK_LINES = 8;

const SUCCESS_SESSION_PATTERN = /sessionService\.generate(?:WithTransaction)?\(/;
const SUCCESS_AUDIT_PATTERN = /AuditEvent\.LOGIN\b/;
const TOTP_GATE_PATTERN = /evaluateLoginMfaGate\(/;

/**
 * Entry files that mint a session directly and therefore carry the success
 * audit and TOTP gate themselves. Declared explicitly: a renamed or relocated
 * mint call then fails the contract instead of silently skipping checks 2-3,
 * and a delegating entry that starts minting on its own is rejected (R34-05).
 */
const DIRECT_MINT_FILES = ["auth.service.ts"];

/** A direct mint must sit this close to its TOTP gate and LOGIN audit record. */
const MINT_PROXIMITY_LINES = 60;

/**
 * Out-of-band identity channels that resolve the user without the credential
 * eligibility gates (OAuth profile / mini-program phone ownership). They must
 * issue sessions exclusively through AuthService.issueLoginSession().
 */
const SHARED_ISSUANCE_CHANNEL_FILES = [
  "lark/lark-auth.service.ts",
  "nightwatch/nightwatch-auth.service.ts",
  "wechat/auth.service.ts",
];
const SHARED_ISSUANCE_PATTERN = /authService\.issueLoginSession\(/;

function readLines(relativePath: string): string[] {
  return readFileSync(join(AUTH_DIR, relativePath), "utf8").split("\n");
}

function findUncoveredRejections(lines: string[]): number[] {
  const uncovered: number[] = [];
  lines.forEach((line, index) => {
    if (!REJECTION_PATTERN.test(line)) return;
    const windowStart = Math.max(0, index - LOOKBACK_LINES);
    const window = lines.slice(windowStart, index + 1).join("\n");
    if (AUDIT_CALL_PATTERN.test(window) || EXEMPTION_COMMENT_PATTERN.test(window)) return;
    uncovered.push(index + 1);
  });
  return uncovered;
}

/** Index of the first line matching the pattern, or -1 when absent. */
function firstMatchIndex(lines: string[], pattern: RegExp): number {
  return lines.findIndex((line) => pattern.test(line));
}

describe("login audit coverage contract", () => {
  for (const relativePath of LOGIN_ENTRY_FILES) {
    it(`${relativePath}: every identity-resolved rejection is audited or explicitly exempt`, () => {
      const uncovered = findUncoveredRejections(readLines(relativePath));
      assert.deepEqual(
        uncovered,
        [],
        `${relativePath} rejects a login at line(s) ${uncovered.join(", ")} without a nearby ` +
          `recordLoginFailure/auditLogService.record call or an explicit "audit: not required"/"handshake" exemption comment.`,
      );
    });

    it(`${relativePath}: direct-mint status matches the declared roll-call`, () => {
      const mintIndex = firstMatchIndex(readLines(relativePath), SUCCESS_SESSION_PATTERN);
      const declared = DIRECT_MINT_FILES.includes(relativePath);
      assert.equal(
        mintIndex >= 0,
        declared,
        declared
          ? `${relativePath} is listed in DIRECT_MINT_FILES but no sessionService.generate() call was found — ` +
              `if the mint moved, move the declaration with it.`
          : `${relativePath} mints a session directly — declare it in DIRECT_MINT_FILES and add the success ` +
              `audit plus TOTP gate, or route it through AuthService.issueLoginSession().`,
      );
    });

    it(`${relativePath}: a directly-minted session records AuditEvent.LOGIN right after it`, () => {
      const lines = readLines(relativePath);
      const mintIndex = firstMatchIndex(lines, SUCCESS_SESSION_PATTERN);
      if (mintIndex < 0) return;
      const auditIndex = lines.findIndex((line, index) => index > mintIndex && SUCCESS_AUDIT_PATTERN.test(line));
      assert.ok(
        auditIndex >= 0 && auditIndex - mintIndex <= MINT_PROXIMITY_LINES,
        `${relativePath} mints a session at line ${mintIndex + 1} but does not record AuditEvent.LOGIN ` +
          `within ${MINT_PROXIMITY_LINES} lines after it — the LOGIN audit must follow the mint, never precede it.`,
      );
    });

    it(`${relativePath}: a directly-minted session passes the account-level TOTP gate first`, () => {
      const lines = readLines(relativePath);
      const mintIndex = firstMatchIndex(lines, SUCCESS_SESSION_PATTERN);
      if (mintIndex < 0) return;
      const gateIndex = firstMatchIndex(lines, TOTP_GATE_PATTERN);
      assert.ok(
        gateIndex >= 0 && gateIndex < mintIndex && mintIndex - gateIndex <= MINT_PROXIMITY_LINES,
        `${relativePath} mints a session via sessionService.generate() at line ${mintIndex + 1} without a ` +
          `preceding evaluateLoginMfaGate() — every session-minting login path must enforce the ` +
          `account-level TOTP gate before generating the session (see ADR-007).`,
      );
    });
  }

  for (const relativePath of SHARED_ISSUANCE_CHANNEL_FILES) {
    it(`${relativePath}: issues sessions only through the shared AuthService.issueLoginSession()`, () => {
      const content = readLines(relativePath).join("\n");
      assert.ok(
        !SUCCESS_SESSION_PATTERN.test(content),
        `${relativePath} mints a session directly via sessionService.generate() — out-of-band identity ` +
          `channels must route through AuthService.issueLoginSession() so the TOTP gate, rate-limit ` +
          `reset, refresh-token transport and LOGIN audit stay uniform across channels.`,
      );
      assert.ok(
        SHARED_ISSUANCE_PATTERN.test(content),
        `${relativePath} never calls authService.issueLoginSession() — the channel must issue sessions ` +
          `through the shared exit instead of a private path.`,
      );
    });
  }
});
