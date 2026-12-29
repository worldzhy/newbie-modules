import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isDottedNumericVersion,
  isLicenseTerm,
  isValidKeyWrap,
  isValidProductKey,
  licenseSettingsProblems,
  licenseTokenClaimsProblems,
  type LicenseTokenClaimsShape,
} from "./license-validators";

const KEY_WRAP = Buffer.alloc(32, 1).toString("base64url");

test("minAppVersion accepts dotted numeric versions only", () => {
  assert.equal(isDottedNumericVersion("0.1.0"), true);
  assert.equal(isDottedNumericVersion("1"), true);
  assert.equal(isDottedNumericVersion("10.20.30.40"), true);
  for (const invalid of ["", "v0.1.0", "0.1.0-beta", "0.1.", ".1", "0.1.x", "0.1.0 "]) {
    assert.equal(isDottedNumericVersion(invalid), false, `${invalid} should be rejected`);
  }
});

test("product keys are lowercase hyphenated words within the length bound", () => {
  assert.equal(isValidProductKey("example-product"), true);
  assert.equal(isValidProductKey("a"), true);
  for (const invalid of [
    "",
    "Example",
    "example_product",
    "-example",
    "example-",
    "example--product",
    "a".repeat(65),
  ]) {
    assert.equal(isValidProductKey(invalid), false, `${invalid} should be rejected`);
  }
});

test("plan terms accept only month, quarter and year", () => {
  for (const term of ["month", "quarter", "year"]) {
    assert.equal(isLicenseTerm(term), true, `${term} should be accepted`);
  }
  for (const invalid of ["", "Month", "day", "1m", "annual"]) {
    assert.equal(isLicenseTerm(invalid), false, `${invalid} should be rejected`);
  }
});

test("keyWrap is empty or base64url without padding decoding to exactly 32 bytes", () => {
  assert.equal(isValidKeyWrap(""), true);
  assert.equal(isValidKeyWrap(KEY_WRAP), true);
  assert.equal(KEY_WRAP.length, 43);

  const padded = `${KEY_WRAP}=`;
  const standardBase64 = Buffer.alloc(32, 1).toString("base64");
  const shortKey = Buffer.alloc(31, 1).toString("base64url");
  for (const invalid of [padded, standardBase64, shortKey, "!!!!", `${KEY_WRAP}A`]) {
    assert.equal(isValidKeyWrap(invalid), false, `${invalid} should be rejected`);
  }
});

test("license settings problems cover date, TTL, version, entitlements and devices", () => {
  assert.deepEqual(
    licenseSettingsProblems({
      expiresAt: new Date("2030-01-01T00:00:00Z"),
      tokenTtlHours: 72,
      minAppVersion: "0.1.0",
      entitlements: ["licensed.run"],
      maxDevices: 1,
    }),
    [],
  );

  const problems = licenseSettingsProblems({
    expiresAt: new Date("not-a-date"),
    tokenTtlHours: 0,
    minAppVersion: "0.1.0-beta",
    entitlements: ["licensed.run"],
    maxDevices: 0,
  });
  assert.equal(problems.length, 4);
});

test("token claims problems enforce the pre-sign contract", () => {
  const valid: LicenseTokenClaimsShape = {
    schemaVersion: 1,
    licenseId: "lic-1",
    deviceId: "device-1",
    fingerprint: "machine-a",
    issuedAt: 1_700_000_000,
    expiresAt: 1_700_086_400,
    tokenTtlHours: 72,
    minAppVersion: "0.1.0",
    entitlements: [],
    keyWrap: "",
  };
  assert.deepEqual(licenseTokenClaimsProblems(valid), []);

  assert.ok(
    licenseTokenClaimsProblems({ ...valid, expiresAt: valid.issuedAt }).some((problem) =>
      problem.includes("expiresAt"),
    ),
  );
  assert.ok(
    licenseTokenClaimsProblems({ ...valid, tokenTtlHours: 0 }).some((problem) => problem.includes("tokenTtlHours")),
  );
  assert.ok(
    licenseTokenClaimsProblems({ ...valid, minAppVersion: "0.1.0-beta" }).some((problem) =>
      problem.includes("minAppVersion"),
    ),
  );
  assert.ok(licenseTokenClaimsProblems({ ...valid, keyWrap: "AAAA" }).some((problem) => problem.includes("keyWrap")));
  assert.ok(
    licenseTokenClaimsProblems({ ...valid, fingerprint: " " }).some((problem) => problem.includes("fingerprint")),
  );
});
