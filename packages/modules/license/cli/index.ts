import path from "node:path";
import dotenv from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@generated/prisma/client";
import {
  LICENSE_SIGNING_KEY_ENCRYPTION_ENV,
  LICENSE_TOKEN_FORMATS,
  LicenseAuditEvent,
  type LicenseTokenFormatValue,
} from "../license.constants";
import {
  encryptLicenseSigningPrivateKey,
  generateLicenseSigningKeypair,
  parseLicenseSigningKeyEncryptionKey,
} from "../license-signing-key-cipher";
import { isValidProductKey } from "../license-validators";

/**
 * `newbie license` entry loaded by the framework CLI through
 * `wiring.newbieCli`. Subcommands:
 *
 *   newbie license product create --product <key> --name <displayName> [--format ED25519_JSON_V1]
 *   newbie license keygen --product <key> [--rotate]
 *
 * Both run in the host project directory, read `<cwd>/.env` for
 * PRISMA_DATABASE_URL and LICENSE_SIGNING_KEY_ENCRYPTION_KEY, and write through the
 * host's generated Prisma client. The private key is only ever stored encrypted;
 * the public key (raw 32 bytes, lowercase hex) is printed for delivery.
 */

interface CliCommand {
  command(name: string): CliCommand;
  description(text: string): CliCommand;
  option(flags: string, description: string, defaultValue?: boolean): CliCommand;
  requiredOption(flags: string, description: string): CliCommand;
  action(handler: (this: CliCommand) => unknown): CliCommand;
  opts<T = Record<string, unknown>>(): T;
}

interface LicenseCliOptions {
  cwd: string;
}

export function register(parent: CliCommand, options: LicenseCliOptions): void {
  const product = parent.command("product").description("Manage license products");
  product
    .command("create")
    .description("Register a license product")
    .requiredOption("--product <productKey>", "immutable lowercase product key, e.g. example-product")
    .requiredOption("--name <displayName>", "human-readable product name")
    .option("--format <tokenFormat>", "token wire format (default ED25519_JSON_V1)")
    .action(function (this: CliCommand) {
      const flags = this.opts<{ product: string; name: string; format?: string }>();
      return runCli(() => runProductCreate({ cwd: options.cwd, ...flags }));
    });

  parent
    .command("keygen")
    .description("Generate an Ed25519 signing key pair for a product and print the raw 32-byte public key")
    .requiredOption("--product <productKey>", "product key the key pair signs tokens for")
    .option("--rotate", "retire the active key before creating the new one", false)
    .action(function (this: CliCommand) {
      const flags = this.opts<{ product: string; rotate: boolean }>();
      return runCli(() => runKeygen({ cwd: options.cwd, ...flags }));
    });
}

function runCli(action: () => Promise<void>): Promise<void> {
  return action().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

function loadProjectEnv(cwd: string): void {
  dotenv.config({ path: path.join(cwd, ".env") });
}

function createPrismaClient(): PrismaClient {
  const adapter = new PrismaPg({ connectionString: process.env.PRISMA_DATABASE_URL ?? "" });
  return new PrismaClient({ adapter });
}

async function recordCliAudit(
  prisma: PrismaClient,
  event: string,
  params: { action: string; resourceType: string; resourceId: string; detail: Record<string, unknown> },
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      event,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      result: "success",
      actorType: "system",
      detail: params.detail as Prisma.InputJsonValue,
    },
  });
}

async function runProductCreate(params: {
  cwd: string;
  product: string;
  name: string;
  format?: string;
}): Promise<void> {
  loadProjectEnv(params.cwd);
  const productKey = params.product.trim();
  if (!isValidProductKey(productKey)) {
    throw new Error("product key must be lowercase alphanumeric words joined by hyphens (max 64 characters).");
  }
  const displayName = params.name.trim();
  if (!displayName) {
    throw new Error("--name must not be blank.");
  }
  const tokenFormat = params.format ?? LICENSE_TOKEN_FORMATS[0];
  if (!(LICENSE_TOKEN_FORMATS as readonly string[]).includes(tokenFormat)) {
    throw new Error(`unsupported token format '${tokenFormat}'; expected one of ${LICENSE_TOKEN_FORMATS.join(", ")}.`);
  }

  const prisma = createPrismaClient();
  try {
    const existing = await prisma.licenseProduct.findUnique({ where: { productKey } });
    if (existing) {
      throw new Error(`license product '${productKey}' already exists.`);
    }
    const product = await prisma.licenseProduct.create({
      data: { productKey, displayName, tokenFormat: tokenFormat as LicenseTokenFormatValue },
    });
    await recordCliAudit(prisma, LicenseAuditEvent.PRODUCT_CREATED, {
      action: "create",
      resourceType: "LicenseProduct",
      resourceId: product.productKey,
      detail: { productId: product.id, tokenFormat: product.tokenFormat },
    });
    console.info(`License product created: ${product.productKey} (${product.id})`);
  } finally {
    await prisma.$disconnect();
  }
}

async function runKeygen(params: { cwd: string; product: string; rotate: boolean }): Promise<void> {
  loadProjectEnv(params.cwd);
  const productKey = params.product.trim();
  const masterKey = parseLicenseSigningKeyEncryptionKey(process.env[LICENSE_SIGNING_KEY_ENCRYPTION_ENV]);
  const prisma = createPrismaClient();
  try {
    const product = await prisma.licenseProduct.findUnique({ where: { productKey } });
    if (!product) {
      throw new Error(
        `license product '${productKey}' does not exist; create it first with 'newbie license product create'.`,
      );
    }
    const activeKey = await prisma.licenseSigningKey.findFirst({
      where: { productId: product.id, status: "ACTIVE" },
    });
    if (activeKey && !params.rotate) {
      throw new Error(
        `license product '${productKey}' already has an active signing key (${activeKey.id}); ` +
          "pass --rotate to retire it and generate a new key pair (tokens signed by the old key stop verifying).",
      );
    }

    const keypair = generateLicenseSigningKeypair();
    const privateKeyCipher = encryptLicenseSigningPrivateKey(keypair.privateKeyDer, masterKey);
    const created = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      if (activeKey) {
        await tx.licenseSigningKey.update({
          where: { id: activeKey.id },
          data: { status: "RETIRED", retiredAt: new Date() },
        });
      }
      return tx.licenseSigningKey.create({
        data: {
          productId: product.id,
          publicKey: keypair.publicKey,
          privateKeyCipher,
          status: "ACTIVE",
        },
      });
    });
    await recordCliAudit(prisma, LicenseAuditEvent.SIGNING_KEY_CREATED, {
      action: "create",
      resourceType: "LicenseSigningKey",
      resourceId: created.id,
      detail: { productKey: product.productKey, publicKey: created.publicKey },
    });

    console.info(`License product: ${product.productKey} (${product.id})`);
    console.info(`Signing key: ${created.id}${activeKey ? ` (retired previous key ${activeKey.id})` : ""}`);
    console.info(`Public key (Ed25519 raw 32 bytes, hex): ${created.publicKey}`);
    console.info("The private key is stored encrypted and was not printed.");
  } finally {
    await prisma.$disconnect();
  }
}
