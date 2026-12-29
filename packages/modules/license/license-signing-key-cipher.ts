import { createCipheriv, createDecipheriv, generateKeyPairSync, randomBytes } from "node:crypto";
import { LICENSE_SIGNING_KEY_ENCRYPTION_ENV } from "./license.constants";

/**
 * Signing key material handling (ADR-103 D3).
 *
 * The signing private key is stored only as an AES-256-GCM envelope under the
 * module's single master key (`LICENSE_SIGNING_KEY_ENCRYPTION_KEY`, base64 of 32 raw
 * bytes). Envelope shape mirrors the host credential cipher: `v1:<iv>:<tag>:<ciphertext>`,
 * every part standard base64. Errors never quote key material.
 */

const CIPHER_VERSION = "v1";
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const MASTER_KEY_BYTES = 32;
const ED25519_KEY_BYTES = 32;

export class LicenseSigningKeyCipherError extends Error {}

/** Parse the base64-encoded 32-byte master key; missing or wrong length fails closed. */
export function parseLicenseSigningKeyEncryptionKey(
  raw: string | undefined,
  envName = LICENSE_SIGNING_KEY_ENCRYPTION_ENV,
): Buffer {
  const value = raw?.trim();
  if (!value) {
    throw new LicenseSigningKeyCipherError(
      `${envName} is not set; license signing keys cannot be encrypted or decrypted.`,
    );
  }
  const key = Buffer.from(value, "base64");
  if (key.length !== MASTER_KEY_BYTES) {
    throw new LicenseSigningKeyCipherError(`${envName} must be a base64-encoded 32-byte key.`);
  }
  return key;
}

export interface GeneratedLicenseSigningKeypair {
  /** Raw 32-byte Ed25519 public key, lowercase hex. */
  publicKey: string;
  /** PKCS#8 DER private key; encrypt before storing. */
  privateKeyDer: Buffer;
}

/** Generate a fresh Ed25519 key pair and expose the raw 32-byte public key. */
export function generateLicenseSigningKeypair(): GeneratedLicenseSigningKeypair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privateKeyDer = privateKey.export({ format: "der", type: "pkcs8" });
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPublicKey = spki.subarray(spki.length - ED25519_KEY_BYTES);
  return { publicKey: rawPublicKey.toString("hex"), privateKeyDer: Buffer.from(privateKeyDer) };
}

/** Encrypt a PKCS#8 DER private key under the master key. */
export function encryptLicenseSigningPrivateKey(privateKeyDer: Buffer, masterKey: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
  const ciphertext = Buffer.concat([cipher.update(privateKeyDer), cipher.final()]);
  return [
    CIPHER_VERSION,
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

/** Decrypt a stored private key; a wrong master key or tampered envelope fails closed. */
export function decryptLicenseSigningPrivateKey(cipherText: string, masterKey: Buffer): Buffer {
  const [version, ivPart, tagPart, dataPart] = cipherText.split(":");
  if (version !== CIPHER_VERSION || !ivPart || !tagPart || !dataPart) {
    throw new LicenseSigningKeyCipherError("The stored license signing key is not in the expected format.");
  }

  try {
    const iv = Buffer.from(ivPart, "base64");
    const authTag = Buffer.from(tagPart, "base64");
    if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
      throw new Error("invalid envelope");
    }
    const decipher = createDecipheriv("aes-256-gcm", masterKey, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(Buffer.from(dataPart, "base64")), decipher.final()]);
  } catch {
    throw new LicenseSigningKeyCipherError(
      `The stored license signing key cannot be decrypted with the current ${LICENSE_SIGNING_KEY_ENCRYPTION_ENV}.`,
    );
  }
}
