import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import {
  decryptLicenseSigningPrivateKey,
  encryptLicenseSigningPrivateKey,
  generateLicenseSigningKeypair,
  LicenseSigningKeyCipherError,
  parseLicenseSigningKeyEncryptionKey,
} from "./license-signing-key-cipher";

const MASTER_KEY_BASE64 = Buffer.alloc(32, 5).toString("base64");
const OTHER_MASTER_KEY_BASE64 = Buffer.alloc(32, 6).toString("base64");

test("the master key must be present and decode to exactly 32 bytes", () => {
  assert.throws(() => parseLicenseSigningKeyEncryptionKey(undefined), LicenseSigningKeyCipherError);
  assert.throws(() => parseLicenseSigningKeyEncryptionKey(""), LicenseSigningKeyCipherError);
  assert.throws(() => parseLicenseSigningKeyEncryptionKey("not-base64-32-bytes"), LicenseSigningKeyCipherError);
  assert.throws(
    () => parseLicenseSigningKeyEncryptionKey(Buffer.alloc(16, 1).toString("base64")),
    LicenseSigningKeyCipherError,
  );

  const key = parseLicenseSigningKeyEncryptionKey(MASTER_KEY_BASE64);
  assert.equal(key.length, 32);
});

test("a generated key pair exposes the raw 32-byte public key matching the private key", () => {
  const keypair = generateLicenseSigningKeypair();
  assert.match(keypair.publicKey, /^[0-9a-f]{64}$/);

  const privateKey = createPrivateKey({ key: keypair.privateKeyDer, format: "der", type: "pkcs8" });
  const derivedSpki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  assert.equal(derivedSpki.subarray(derivedSpki.length - 32).toString("hex"), keypair.publicKey);
});

test("private key encryption round-trips under the same master key", () => {
  const masterKey = parseLicenseSigningKeyEncryptionKey(MASTER_KEY_BASE64);
  const keypair = generateLicenseSigningKeypair();
  const cipherText = encryptLicenseSigningPrivateKey(keypair.privateKeyDer, masterKey);

  assert.match(cipherText, /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.equal(cipherText.includes(keypair.privateKeyDer.toString("base64")), false);
  assert.deepEqual(decryptLicenseSigningPrivateKey(cipherText, masterKey), keypair.privateKeyDer);
});

test("decryption fails closed with a wrong key, a tampered envelope or a bad shape", () => {
  const masterKey = parseLicenseSigningKeyEncryptionKey(MASTER_KEY_BASE64);
  const otherKey = parseLicenseSigningKeyEncryptionKey(OTHER_MASTER_KEY_BASE64);
  const keypair = generateLicenseSigningKeypair();
  const cipherText = encryptLicenseSigningPrivateKey(keypair.privateKeyDer, masterKey);

  assert.throws(() => decryptLicenseSigningPrivateKey(cipherText, otherKey), LicenseSigningKeyCipherError);
  const parts = cipherText.split(":");
  const tampered = [parts[0], parts[1], parts[2], Buffer.from("tampered").toString("base64")].join(":");
  assert.throws(() => decryptLicenseSigningPrivateKey(tampered, masterKey), LicenseSigningKeyCipherError);
  assert.throws(() => decryptLicenseSigningPrivateKey("v2:a:b:c", masterKey), LicenseSigningKeyCipherError);
  assert.throws(() => decryptLicenseSigningPrivateKey("", masterKey), LicenseSigningKeyCipherError);
});
