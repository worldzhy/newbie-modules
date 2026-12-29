import { test } from "node:test";
import assert from "node:assert/strict";
import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import type { AuditLogService } from "@modules/audit/audit-log.service";
import { Prisma } from "@generated/prisma/client";
import { encryptLicenseSigningPrivateKey, generateLicenseSigningKeypair } from "./license-signing-key-cipher";
import { verifyEd25519JsonV1Token } from "./license-ed25519-json-token-codec";
import { LicenseTokenSigner } from "./license-token-signer";
import { LicenseService } from "./license.service";

/**
 * Behavior tests for LicenseService + LicenseTokenSigner (ADR-103). Prisma is
 * replaced by an in-memory fake so the tests exercise validation, scope
 * scoping, seat binding limits, token issuance and audit payloads without a
 * database. Real Ed25519 signing runs against a generated key pair.
 */

const MASTER_KEY_BASE64 = Buffer.alloc(32, 5).toString("base64");
const OTHER_MASTER_KEY_BASE64 = Buffer.alloc(32, 6).toString("base64");
const KEYPAIR = generateLicenseSigningKeypair();
const PRIVATE_KEY_CIPHER = encryptLicenseSigningPrivateKey(
  KEYPAIR.privateKeyDer,
  Buffer.from(MASTER_KEY_BASE64, "base64"),
);

const NOW = new Date();
const FUTURE = new Date(Date.now() + 30 * 86_400_000);
const PAST = new Date(Date.now() - 86_400_000);

function productRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "product-1",
    productKey: "example-product",
    displayName: "Example Product",
    tokenFormat: "ED25519_JSON_V1",
    isActive: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function licenseRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "license-row-1",
    licenseId: "11111111-1111-4111-8111-111111111111",
    productId: "product-1",
    ownerUserId: "user-1",
    expiresAt: FUTURE,
    tokenTtlHours: 72,
    minAppVersion: "0.1.0",
    entitlements: ["licensed.run"],
    maxSeats: 2,
    revokedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function seatRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "seat-row-1",
    seatId: "22222222-2222-4222-8222-222222222222",
    licenseId: "11111111-1111-4111-8111-111111111111",
    fingerprint: "fingerprint-a",
    label: null,
    boundAt: NOW,
    revokedAt: null,
    lastTokenIssuedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function signingKeyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "key-1",
    productId: "product-1",
    publicKey: KEYPAIR.publicKey,
    privateKeyCipher: PRIVATE_KEY_CIPHER,
    status: "ACTIVE",
    createdAt: NOW,
    retiredAt: null,
    ...overrides,
  };
}

interface Seed {
  products?: Record<string, unknown>[];
  licenses?: Record<string, unknown>[];
  seats?: Record<string, unknown>[];
  signingKeys?: Record<string, unknown>[];
}

function matches(row: Record<string, unknown>, where: Record<string, unknown> | undefined): boolean {
  return Object.entries(where ?? {}).every(([key, value]) => row[key] === value);
}

function sortRows(rows: Record<string, unknown>[], orderBy: Record<string, string> | undefined) {
  if (!orderBy) return rows;
  const [field, direction] = Object.entries(orderBy)[0] ?? [];
  if (!field) return rows;
  const sorted = [...rows].sort((left, right) => {
    const leftValue = left[field] as number | string | Date;
    const rightValue = right[field] as number | string | Date;
    return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
  });
  return direction === "desc" ? sorted.reverse() : sorted;
}

function createFakePrisma(seed: Seed = {}) {
  const products = (seed.products ?? []).map((row) => ({ ...row }));
  const licenses = (seed.licenses ?? []).map((row) => ({ ...row }));
  const seats = (seed.seats ?? []).map((row) => ({ ...row }));
  const signingKeys = (seed.signingKeys ?? []).map((row) => ({ ...row }));
  let sequence = 0;
  const nextId = (prefix: string) => `${prefix}-${++sequence}`;

  const withProduct = (license: Record<string, unknown> | null, include: any) => {
    if (!license || !include?.product) return license;
    return { ...license, product: products.find((product) => product.id === license.productId) ?? null };
  };
  const withLicense = (seat: Record<string, unknown> | null, include: any) => {
    if (!seat || !include?.license) return seat;
    const license = licenses.find((row) => row.licenseId === seat.licenseId) ?? null;
    return { ...seat, license: withProduct(license, include.license.include) };
  };

  const prisma: any = {
    licenseProduct: {
      findUnique: async ({ where }: any) =>
        products.find((row) => (where.id ? row.id === where.id : row.productKey === where.productKey)) ?? null,
      create: async ({ data }: any) => {
        const row = {
          id: nextId("product"),
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        products.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const row = products.find((candidate) =>
          where.productKey ? candidate.productKey === where.productKey : candidate.id === where.id,
        );
        if (!row) throw new Error("licenseProduct not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
    license: {
      findUnique: async ({ where, include }: any) => {
        const row =
          licenses.find((candidate) =>
            where.licenseId ? candidate.licenseId === where.licenseId : candidate.id === where.id,
          ) ?? null;
        return withProduct(row, include);
      },
      findFirst: async ({ where, orderBy, include }: any) => {
        const row =
          sortRows(
            licenses.filter((candidate) => matches(candidate, where)),
            orderBy,
          )[0] ?? null;
        return withProduct(row, include);
      },
      create: async ({ data }: any) => {
        const row = {
          id: nextId("license-row"),
          licenseId: `33333333-3333-4333-8333-${String(++sequence).padStart(12, "0")}`,
          revokedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          entitlements: [],
          ...data,
        };
        licenses.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const row = licenses.find((candidate) => candidate.licenseId === where.licenseId);
        if (!row) throw new Error("license not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
    licenseSeat: {
      findUnique: async ({ where, include }: any) => {
        const row =
          seats.find((candidate) => (where.seatId ? candidate.seatId === where.seatId : candidate.id === where.id)) ??
          null;
        return withLicense(row, include);
      },
      findFirst: async ({ where, orderBy, include }: any) => {
        const row =
          sortRows(
            seats.filter((candidate) => matches(candidate, where)),
            orderBy,
          )[0] ?? null;
        return withLicense(row, include);
      },
      create: async ({ data }: any) => {
        const row = {
          id: nextId("seat-row"),
          seatId: `44444444-4444-4444-8444-${String(++sequence).padStart(12, "0")}`,
          boundAt: new Date(),
          revokedAt: null,
          lastTokenIssuedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        seats.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const row = seats.find((candidate) => candidate.seatId === where.seatId);
        if (!row) throw new Error("licenseSeat not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        const targets = seats.filter((candidate) => matches(candidate, where));
        for (const row of targets) Object.assign(row, data, { updatedAt: new Date() });
        return { count: targets.length };
      },
      count: async ({ where }: any) => seats.filter((candidate) => matches(candidate, where)).length,
    },
    licenseSigningKey: {
      findFirst: async ({ where }: any) => signingKeys.find((candidate) => matches(candidate, where)) ?? null,
    },
    findManyInManyPages: async ({ model, pagination, findManyArgs }: any) => {
      const table =
        model === Prisma.ModelName.LicenseProduct ? products : model === Prisma.ModelName.License ? licenses : seats;
      const rows = sortRows(
        table.filter((candidate) => matches(candidate, findManyArgs?.where)),
        findManyArgs?.orderBy,
      );
      const page = pagination?.page ?? 0;
      const pageSize = pagination?.pageSize ?? 20;
      const records = rows.slice(page * pageSize, page * pageSize + pageSize);
      return {
        records,
        pagination: { page, pageSize, countOfCurrentPage: records.length, countOfTotal: rows.length },
      };
    },
    $transaction: async (arg: any) => (typeof arg === "function" ? arg(prisma) : Promise.all(arg)),
  };
  return prisma;
}

function buildService(seed: Seed = {}, masterKey = MASTER_KEY_BASE64) {
  const prisma = createFakePrisma(seed);
  const auditRecords: { event: string; params: Record<string, unknown> }[] = [];
  const auditLogService = {
    record: async (event: string, params: Record<string, unknown>) => {
      auditRecords.push({ event, params });
    },
  } as unknown as AuditLogService;
  const configValues: Record<string, string | undefined> = {
    "modules.license.keyEncryptionKey": masterKey,
  };
  const config = { get: (key: string) => configValues[key] } as unknown as ConfigService;
  const tokenSigner = new LicenseTokenSigner(prisma as PrismaService, config);
  const service = new LicenseService(prisma as PrismaService, tokenSigner, auditLogService);
  return { prisma, service, auditRecords, configValues };
}

const BASE_SEED: Seed = {
  products: [productRow()],
  licenses: [licenseRow()],
  seats: [seatRow()],
  signingKeys: [signingKeyRow()],
};

// --- Products ----------------------------------------------------------------

test("createProduct registers a product with the default format and audits it", async () => {
  const { service, auditRecords } = buildService({});
  const product = await service.createProduct({
    actorId: "admin-1",
    productKey: "example-product",
    displayName: "Example Product",
  });

  assert.equal(product.productKey, "example-product");
  assert.equal(product.tokenFormat, "ED25519_JSON_V1");
  assert.equal(auditRecords.length, 1);
  assert.equal(auditRecords[0].event, "license.product_created");
  assert.equal(auditRecords[0].params.action, "create");
  assert.equal(auditRecords[0].params.resourceType, Prisma.ModelName.LicenseProduct);
  assert.equal(auditRecords[0].params.resourceId, "example-product");
  assert.equal(auditRecords[0].params.actorId, "admin-1");
});

test("createProduct rejects duplicate keys, invalid keys and unsupported formats", async () => {
  const { service } = buildService({ products: [productRow()] });
  await assert.rejects(
    () => service.createProduct({ actorId: "admin-1", productKey: "example-product", displayName: "Dup" }),
    ConflictException,
  );
  await assert.rejects(
    () => service.createProduct({ actorId: "admin-1", productKey: "Not Valid", displayName: "Bad" }),
    BadRequestException,
  );
  await assert.rejects(
    () =>
      service.createProduct({
        actorId: "admin-1",
        productKey: "other-product",
        displayName: "Other",
        tokenFormat: "JWT_RS256",
      }),
    BadRequestException,
  );
});

test("updateProduct patches displayName/isActive and rejects empty patches", async () => {
  const { service, auditRecords } = buildService({ products: [productRow()] });
  const updated = await service.updateProduct("example-product", { actorId: "admin-1", isActive: false });
  assert.equal(updated.isActive, false);
  assert.equal(auditRecords[0].event, "license.product_updated");

  await assert.rejects(() => service.updateProduct("example-product", { actorId: "admin-1" }), BadRequestException);
  await assert.rejects(() => service.getProduct("missing-product"), NotFoundException);
});

// --- Licenses ----------------------------------------------------------------

test("createLicense persists a license with defaults and audits it", async () => {
  const { service, auditRecords } = buildService({ products: [productRow()] });
  const license = await service.createLicense({
    actorId: "admin-1",
    productId: "product-1",
    expiresAt: FUTURE,
    tokenTtlHours: 72,
    minAppVersion: "0.1.0",
    maxSeats: 1,
  });

  assert.equal(license.ownerUserId, null);
  assert.deepEqual(license.entitlements, []);
  assert.equal(auditRecords[0].event, "license.created");
  assert.equal(auditRecords[0].params.action, "create");
  assert.equal(auditRecords[0].params.resourceType, Prisma.ModelName.License);
  assert.equal(auditRecords[0].params.resourceId, license.licenseId);
});

test("createLicense rejects unknown or inactive products and invalid settings", async () => {
  const { service } = buildService({
    products: [productRow(), productRow({ id: "product-2", productKey: "inactive-product", isActive: false })],
  });

  await assert.rejects(
    () =>
      service.createLicense({
        actorId: "admin-1",
        productId: "missing-product",
        expiresAt: FUTURE,
        tokenTtlHours: 72,
        minAppVersion: "0.1.0",
        maxSeats: 1,
      }),
    NotFoundException,
  );
  await assert.rejects(
    () =>
      service.createLicense({
        actorId: "admin-1",
        productId: "product-2",
        expiresAt: FUTURE,
        tokenTtlHours: 72,
        minAppVersion: "0.1.0",
        maxSeats: 1,
      }),
    BadRequestException,
  );
  await assert.rejects(
    () =>
      service.createLicense({
        actorId: "admin-1",
        productId: "product-1",
        expiresAt: FUTURE,
        tokenTtlHours: 72,
        minAppVersion: "0.1.0-beta",
        maxSeats: 1,
      }),
    BadRequestException,
  );
});

test("updateLicense patches settings and refuses a seat cap below active seats", async () => {
  const { service, auditRecords } = buildService({
    products: [productRow()],
    licenses: [licenseRow({ maxSeats: 2 })],
    seats: [
      seatRow(),
      seatRow({ id: "seat-row-2", seatId: "22222222-2222-4222-8222-222222222223", fingerprint: "fingerprint-b" }),
    ],
  });

  const updated = await service.updateLicense("11111111-1111-4111-8111-111111111111", {
    actorId: "admin-1",
    minAppVersion: "0.2.0",
    entitlements: ["licensed.run", "licensed.export"],
  });
  assert.equal(updated.minAppVersion, "0.2.0");
  assert.deepEqual(updated.entitlements, ["licensed.run", "licensed.export"]);
  assert.equal(auditRecords[0].event, "license.updated");

  await assert.rejects(
    () =>
      service.updateLicense("11111111-1111-4111-8111-111111111111", {
        actorId: "admin-1",
        maxSeats: 1,
      }),
    BadRequestException,
  );
  await assert.rejects(
    () => service.updateLicense("11111111-1111-4111-8111-111111111111", { actorId: "admin-1" }),
    BadRequestException,
  );
});

test("updateLicense refuses a revoked license", async () => {
  const { service } = buildService({
    products: [productRow()],
    licenses: [licenseRow({ revokedAt: NOW })],
  });
  await assert.rejects(
    () => service.updateLicense("11111111-1111-4111-8111-111111111111", { actorId: "admin-1", maxSeats: 3 }),
    BadRequestException,
  );
});

test("revokeLicense revokes the license and its active seats once", async () => {
  const { service, prisma, auditRecords } = buildService(BASE_SEED);
  const revoked = await service.revokeLicense("11111111-1111-4111-8111-111111111111", { actorId: "admin-1" });

  assert.ok(revoked.revokedAt);
  assert.equal(auditRecords.length, 1);
  assert.equal(auditRecords[0].event, "license.revoked");
  assert.equal(auditRecords[0].params.action, "revoke");
  const seats = await prisma.licenseSeat.count({ where: { licenseId: "11111111-1111-4111-8111-111111111111" } });
  assert.equal(seats, 1);
  const active = await prisma.licenseSeat.count({
    where: { licenseId: "11111111-1111-4111-8111-111111111111", revokedAt: null },
  });
  assert.equal(active, 0);

  await service.revokeLicense("11111111-1111-4111-8111-111111111111", { actorId: "admin-1" });
  assert.equal(auditRecords.length, 1);
});

test("listLicenses filters by productId and ownerUserId through the pagination helper", async () => {
  const { service } = buildService({
    products: [productRow()],
    licenses: [
      licenseRow(),
      licenseRow({ id: "license-row-2", licenseId: "11111111-1111-4111-8111-111111111112", ownerUserId: "user-2" }),
    ],
  });
  const page = await service.listLicenses({ ownerUserId: "user-2", page: 0, pageSize: 10 });
  assert.equal(page.records.length, 1);
  assert.equal(page.records[0].ownerUserId, "user-2");
  assert.equal(page.pagination.countOfTotal, 1);
});

// --- Seats -------------------------------------------------------------------

test("bindSeat creates a seat, audits ids only, and enforces fingerprint and maxSeats", async () => {
  const { service, auditRecords } = buildService({
    products: [productRow()],
    licenses: [licenseRow({ maxSeats: 1 })],
    seats: [],
  });

  const seat = await service.bindSeat("11111111-1111-4111-8111-111111111111", {
    actorId: "admin-1",
    fingerprint: "fingerprint-a",
    label: "Workstation",
  });
  assert.equal(seat.fingerprint, "fingerprint-a");
  assert.equal(seat.label, "Workstation");
  assert.equal(auditRecords[0].event, "license.seat_bound");
  assert.equal(auditRecords[0].params.resourceType, Prisma.ModelName.LicenseSeat);
  assert.equal(auditRecords[0].params.resourceId, seat.seatId);
  assert.deepEqual(auditRecords[0].params.detail, { licenseId: "11111111-1111-4111-8111-111111111111" });
  assert.equal(JSON.stringify(auditRecords[0].params.detail).includes("fingerprint-a"), false);

  await assert.rejects(
    () =>
      service.bindSeat("11111111-1111-4111-8111-111111111111", {
        actorId: "admin-1",
        fingerprint: "fingerprint-a",
      }),
    ConflictException,
  );
  await assert.rejects(
    () =>
      service.bindSeat("11111111-1111-4111-8111-111111111111", {
        actorId: "admin-1",
        fingerprint: "fingerprint-b",
      }),
    BadRequestException,
  );
});

test("bindSeat refuses revoked and expired licenses", async () => {
  const { service } = buildService({
    products: [productRow()],
    licenses: [licenseRow({ revokedAt: NOW })],
  });
  await assert.rejects(
    () =>
      service.bindSeat("11111111-1111-4111-8111-111111111111", { actorId: "admin-1", fingerprint: "fingerprint-a" }),
    BadRequestException,
  );

  const expired = buildService({ products: [productRow()], licenses: [licenseRow({ expiresAt: PAST })] });
  await assert.rejects(
    () =>
      expired.service.bindSeat("11111111-1111-4111-8111-111111111111", {
        actorId: "admin-1",
        fingerprint: "fingerprint-a",
      }),
    BadRequestException,
  );
  await assert.rejects(
    () => service.bindSeat("missing-license", { actorId: "admin-1", fingerprint: "fingerprint-a" }),
    NotFoundException,
  );
});

test("revokeSeat revokes one seat and keeps foreign seat ids indistinguishable from missing", async () => {
  const { service, auditRecords } = buildService(BASE_SEED);
  const revoked = await service.revokeSeat(
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
    { actorId: "admin-1" },
  );
  assert.ok(revoked.revokedAt);
  assert.equal(auditRecords[0].event, "license.seat_revoked");
  assert.equal(auditRecords[0].params.action, "revoke");

  await assert.rejects(
    () =>
      service.revokeSeat("99999999-9999-4999-8999-999999999999", "22222222-2222-4222-8222-222222222222", {
        actorId: "admin-1",
      }),
    NotFoundException,
  );
});

// --- Token issuance ----------------------------------------------------------

test("issueToken signs a verifiable token from the seat's license and audits ids only", async () => {
  const { service, auditRecords } = buildService(BASE_SEED);
  const keyWrap = Buffer.alloc(32, 2).toString("base64url");
  const issued = await service.issueToken({
    actorId: "admin-1",
    seatId: "22222222-2222-4222-8222-222222222222",
    keyWrap,
  });

  const claims = verifyEd25519JsonV1Token(issued.token, KEYPAIR.publicKey);
  assert.deepEqual(claims, {
    schemaVersion: 1,
    licenseId: "11111111-1111-4111-8111-111111111111",
    seatId: "22222222-2222-4222-8222-222222222222",
    fingerprint: "fingerprint-a",
    issuedAt: issued.issuedAt,
    expiresAt: Math.floor(FUTURE.getTime() / 1000),
    tokenTtlHours: 72,
    minAppVersion: "0.1.0",
    entitlements: ["licensed.run"],
    keyWrap,
  });
  assert.equal(issued.licenseId, claims.licenseId);
  assert.equal(issued.seatId, claims.seatId);
  assert.equal(issued.expiresAt, claims.expiresAt);

  assert.equal(auditRecords.length, 1);
  assert.equal(auditRecords[0].event, "license.issued");
  assert.equal(auditRecords[0].params.action, "issue");
  assert.equal(auditRecords[0].params.resourceType, Prisma.ModelName.License);
  assert.equal(auditRecords[0].params.resourceId, claims.licenseId);
  assert.deepEqual(auditRecords[0].params.detail, { seatId: claims.seatId });
  const auditText = JSON.stringify(auditRecords);
  assert.equal(auditText.includes(issued.token), false);
  assert.equal(auditText.includes(keyWrap), false);
  assert.equal(auditText.includes(PRIVATE_KEY_CIPHER), false);
});

test("issueToken validates keyWrap and fails closed on missing or undecryptable keys", async () => {
  const { service } = buildService(BASE_SEED);
  await assert.rejects(
    () => service.issueToken({ actorId: "admin-1", seatId: "22222222-2222-4222-8222-222222222222", keyWrap: "AAAA" }),
    BadRequestException,
  );
  await assert.rejects(() => service.issueToken({ actorId: "admin-1", seatId: "missing-seat" }), NotFoundException);

  const noKey = buildService({ ...BASE_SEED, signingKeys: [] });
  await assert.rejects(
    () => noKey.service.issueToken({ actorId: "admin-1", seatId: "22222222-2222-4222-8222-222222222222" }),
    ServiceUnavailableException,
  );

  const wrongMasterKey = buildService(BASE_SEED, OTHER_MASTER_KEY_BASE64);
  await assert.rejects(
    () => wrongMasterKey.service.issueToken({ actorId: "admin-1", seatId: "22222222-2222-4222-8222-222222222222" }),
    ServiceUnavailableException,
  );

  const missingMasterKey = buildService(BASE_SEED, "");
  await assert.rejects(
    () => missingMasterKey.service.issueToken({ actorId: "admin-1", seatId: "22222222-2222-4222-8222-222222222222" }),
    ServiceUnavailableException,
  );
});

test("issueToken refuses revoked seats, revoked or expired licenses and inactive products", async () => {
  const revokedSeat = buildService({
    ...BASE_SEED,
    seats: [seatRow({ revokedAt: NOW })],
  });
  await assert.rejects(
    () => revokedSeat.service.issueToken({ actorId: "admin-1", seatId: "22222222-2222-4222-8222-222222222222" }),
    BadRequestException,
  );

  const revokedLicense = buildService({
    ...BASE_SEED,
    licenses: [licenseRow({ revokedAt: NOW })],
  });
  await assert.rejects(
    () => revokedLicense.service.issueToken({ actorId: "admin-1", seatId: "22222222-2222-4222-8222-222222222222" }),
    BadRequestException,
  );

  const expiredLicense = buildService({
    ...BASE_SEED,
    licenses: [licenseRow({ expiresAt: PAST })],
  });
  await assert.rejects(
    () => expiredLicense.service.issueToken({ actorId: "admin-1", seatId: "22222222-2222-4222-8222-222222222222" }),
    BadRequestException,
  );

  const inactiveProduct = buildService({
    ...BASE_SEED,
    products: [productRow({ isActive: false })],
  });
  await assert.rejects(
    () => inactiveProduct.service.issueToken({ actorId: "admin-1", seatId: "22222222-2222-4222-8222-222222222222" }),
    BadRequestException,
  );
});

test("issueToken refuses to sign persisted claims that break the pre-sign rules", async () => {
  const { service } = buildService({
    ...BASE_SEED,
    licenses: [licenseRow({ minAppVersion: "0.1.0-beta" })],
  });
  await assert.rejects(
    () => service.issueToken({ actorId: "admin-1", seatId: "22222222-2222-4222-8222-222222222222" }),
    BadRequestException,
  );
});

test("issueSelfToken binds on first use, reuses the seat afterwards and always returns a new token", async () => {
  const { service, auditRecords } = buildService({
    products: [productRow()],
    licenses: [licenseRow({ maxSeats: 2 })],
    seats: [],
    signingKeys: [signingKeyRow()],
  });

  const first = await service.issueSelfToken({
    ownerUserId: "user-1",
    productKey: "example-product",
    fingerprint: "fingerprint-a",
    label: "Laptop",
  });
  const firstClaims = verifyEd25519JsonV1Token(first.token, KEYPAIR.publicKey);
  assert.equal(firstClaims.fingerprint, "fingerprint-a");
  assert.equal(firstClaims.seatId, first.seatId);
  assert.deepEqual(
    auditRecords.map((entry) => entry.event),
    ["license.seat_bound", "license.issued"],
  );

  const second = await service.issueSelfToken({
    ownerUserId: "user-1",
    productKey: "example-product",
    fingerprint: "fingerprint-a",
  });
  assert.notEqual(second.token, first.token);
  assert.equal(second.seatId, first.seatId);
  const secondClaims = verifyEd25519JsonV1Token(second.token, KEYPAIR.publicKey);
  assert.ok(secondClaims.issuedAt > firstClaims.issuedAt);
  assert.deepEqual(
    auditRecords.map((entry) => entry.event),
    ["license.seat_bound", "license.issued", "license.refreshed"],
  );
  assert.equal(auditRecords[2].params.action, "issue");
});

test("issueSelfToken is scoped by ownerUserId and productKey", async () => {
  const { service } = buildService(BASE_SEED);

  await assert.rejects(
    () =>
      service.issueSelfToken({
        ownerUserId: "someone-else",
        productKey: "example-product",
        fingerprint: "fingerprint-a",
      }),
    NotFoundException,
  );
  await assert.rejects(
    () =>
      service.issueSelfToken({
        ownerUserId: "user-1",
        productKey: "example-product",
        licenseId: "99999999-9999-4999-8999-999999999999",
        fingerprint: "fingerprint-a",
      }),
    NotFoundException,
  );
  await assert.rejects(
    () =>
      service.issueSelfToken({
        ownerUserId: "user-1",
        productKey: "other-product",
        fingerprint: "fingerprint-a",
      }),
    NotFoundException,
  );
});

test("issueSelfToken rejects revoked/expired licenses and a full seat cap", async () => {
  const revoked = buildService({ ...BASE_SEED, licenses: [licenseRow({ revokedAt: NOW })] });
  // Implicit lookup only considers active licenses, so a revoked one is not found.
  await assert.rejects(
    () =>
      revoked.service.issueSelfToken({
        ownerUserId: "user-1",
        productKey: "example-product",
        fingerprint: "fingerprint-new",
      }),
    NotFoundException,
  );
  // An explicit license id surfaces the revocation as a 400.
  await assert.rejects(
    () =>
      revoked.service.issueSelfToken({
        ownerUserId: "user-1",
        productKey: "example-product",
        licenseId: "11111111-1111-4111-8111-111111111111",
        fingerprint: "fingerprint-new",
      }),
    BadRequestException,
  );

  const expired = buildService({ ...BASE_SEED, licenses: [licenseRow({ expiresAt: PAST })] });
  await assert.rejects(
    () =>
      expired.service.issueSelfToken({
        ownerUserId: "user-1",
        productKey: "example-product",
        fingerprint: "fingerprint-new",
      }),
    BadRequestException,
  );

  const full = buildService({
    ...BASE_SEED,
    licenses: [licenseRow({ maxSeats: 1 })],
    seats: [seatRow()],
  });
  await assert.rejects(
    () =>
      full.service.issueSelfToken({
        ownerUserId: "user-1",
        productKey: "example-product",
        fingerprint: "fingerprint-new",
      }),
    BadRequestException,
  );
});
