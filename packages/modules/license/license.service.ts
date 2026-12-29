import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import type { CommonListResponseDto } from "@devbie/newbie/common.dto";
import { Prisma, type License, type LicenseProduct, type LicenseDevice } from "@generated/prisma/client";
import { AuditAction, AuditActorType, AuditLogService } from "@modules/audit/audit-log.service";
import {
  DEFAULT_LICENSE_TOKEN_FORMAT,
  LICENSE_SELF_PROVISION_DEFAULTS,
  LICENSE_STATUSES,
  LICENSE_TOKEN_FORMATS,
  LicenseAuditEvent,
  type LicenseStatusValue,
  type LicenseTermValue,
  type LicenseTokenFormatValue,
} from "./license.constants";
import type { LicenseTokenClaims } from "./license-token-claims";
import { expiryForTerm } from "./license-terms";
import { LicenseTokenSigner } from "./license-token-signer";
import { isLicenseTerm, isValidKeyWrap, isValidProductKey, licenseSettingsProblems } from "./license-validators";

export interface IssuedLicenseToken {
  token: string;
  licenseId: string;
  deviceId: string;
  fingerprint: string;
  issuedAt: number;
  expiresAt: number;
  tokenTtlHours: number;
  minAppVersion: string;
  entitlements: string[];
}

export interface CreateLicenseInput {
  actorId: string;
  productId: string;
  ownerUserId?: string;
  expiresAt: Date;
  tokenTtlHours: number;
  minAppVersion: string;
  entitlements?: string[];
  maxDevices: number;
}

export interface UpdateLicenseInput {
  actorId: string;
  expiresAt?: Date;
  tokenTtlHours?: number;
  minAppVersion?: string;
  entitlements?: string[];
  maxDevices?: number;
}

export interface BindDeviceInput {
  actorId: string;
  fingerprint: string;
  label?: string;
}

export interface IssueSelfTokenInput {
  /** Caller identity resolved by the controller; every lookup is scoped by it. */
  ownerUserId: string;
  productKey: string;
  licenseId?: string;
  fingerprint: string;
  label?: string;
  keyWrap?: string;
  /** Self-service plan term; when present the caller's license is provisioned or extended first. */
  term?: string;
}

export interface SelfLicenseDeviceView {
  deviceId: string;
  label: string | null;
  fingerprintPrefix: string;
  boundAt: Date;
  lastTokenIssuedAt: Date | null;
}

export interface SelfLicenseView {
  licenseId: string;
  productKey: string;
  displayName: string;
  status: LicenseStatusValue;
  expiresAt: Date;
  revokedAt: Date | null;
  maxDevices: number;
  activeDevices: number;
  devices: SelfLicenseDeviceView[];
}

/** Derived status: revocation wins over expiry; expiry at `now` is already expired. */
function licenseStatusOf(license: { revokedAt: Date | null; expiresAt: Date }, now: Date): LicenseStatusValue {
  if (license.revokedAt) return "revoked";
  return license.expiresAt <= now ? "expired" : "active";
}

/**
 * License domain service (ADR-103).
 *
 * Permission checks live in the controller; this service never reads a request
 * user or role and never throws `ForbiddenException`. Every method receives the
 * scope it operates on (`actorId`, `ownerUserId`, `licenseId`) and fails
 * closed when a lookup cannot be satisfied inside that scope. Audit rows carry
 * ids and the operator only — never a token, wrapped key or private key.
 */
@Injectable()
export class LicenseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenSigner: LicenseTokenSigner,
    private readonly auditLogService: AuditLogService,
  ) {}

  // --- License products ------------------------------------------------------

  async listProducts(query: { page?: number; pageSize?: number }): Promise<CommonListResponseDto<LicenseProduct>> {
    return this.prisma.findManyInManyPages({
      model: Prisma.ModelName.LicenseProduct,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: { orderBy: { productKey: "asc" } },
    });
  }

  async getProduct(productKey: string): Promise<LicenseProduct> {
    const product = await this.prisma.licenseProduct.findUnique({ where: { productKey } });
    if (!product) {
      throw new NotFoundException(`License product '${productKey}' does not exist.`);
    }
    return product;
  }

  async createProduct(params: {
    actorId: string;
    productKey: string;
    displayName: string;
    tokenFormat?: string;
  }): Promise<LicenseProduct> {
    const productKey = params.productKey.trim();
    if (!isValidProductKey(productKey)) {
      throw new BadRequestException(
        "productKey must be lowercase alphanumeric words joined by hyphens (max 64 characters).",
      );
    }
    const displayName = params.displayName.trim();
    if (!displayName) {
      throw new BadRequestException("displayName must not be blank.");
    }
    const requestedFormat = params.tokenFormat ?? DEFAULT_LICENSE_TOKEN_FORMAT;
    if (!(LICENSE_TOKEN_FORMATS as readonly string[]).includes(requestedFormat)) {
      throw new BadRequestException(`Unsupported tokenFormat '${requestedFormat}'.`);
    }
    const tokenFormat = requestedFormat as LicenseTokenFormatValue;
    const existing = await this.prisma.licenseProduct.findUnique({ where: { productKey } });
    if (existing) {
      throw new ConflictException(`License product '${productKey}' already exists.`);
    }

    const product = await this.prisma.licenseProduct.create({
      data: { productKey, displayName, tokenFormat },
    });
    await this.auditLogService.record(LicenseAuditEvent.PRODUCT_CREATED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.CREATE,
      resourceType: Prisma.ModelName.LicenseProduct,
      resourceId: product.productKey,
      detail: { productId: product.id, tokenFormat: product.tokenFormat },
    });
    return product;
  }

  async updateProduct(
    productKey: string,
    params: { actorId: string; displayName?: string; isActive?: boolean },
  ): Promise<LicenseProduct> {
    await this.getProduct(productKey);
    const data: Prisma.LicenseProductUpdateInput = {};
    if (params.displayName !== undefined) {
      const displayName = params.displayName.trim();
      if (!displayName) {
        throw new BadRequestException("displayName must not be blank.");
      }
      data.displayName = displayName;
    }
    if (params.isActive !== undefined) {
      data.isActive = params.isActive;
    }
    if (Object.keys(data).length === 0) {
      throw new BadRequestException("No updatable field was provided.");
    }

    const updated = await this.prisma.licenseProduct.update({ where: { productKey }, data });
    await this.auditLogService.record(LicenseAuditEvent.PRODUCT_UPDATED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.UPDATE,
      resourceType: Prisma.ModelName.LicenseProduct,
      resourceId: updated.productKey,
      detail: {
        productId: updated.id,
        displayName: updated.displayName,
        isActive: updated.isActive,
      },
    });
    return updated;
  }

  // --- Licenses --------------------------------------------------------------

  async listLicenses(query: {
    page?: number;
    pageSize?: number;
    productId?: string;
    ownerUserId?: string;
    status?: string;
  }): Promise<CommonListResponseDto<License>> {
    const where: Prisma.LicenseWhereInput = {};
    if (query.productId) where.productId = query.productId;
    if (query.ownerUserId) where.ownerUserId = query.ownerUserId;
    if (query.status !== undefined) {
      if (!(LICENSE_STATUSES as readonly string[]).includes(query.status)) {
        throw new BadRequestException(`Unsupported status '${query.status}'.`);
      }
      const now = new Date();
      if (query.status === "revoked") {
        where.revokedAt = { not: null };
      } else if (query.status === "expired") {
        where.revokedAt = null;
        where.expiresAt = { lte: now };
      } else {
        where.revokedAt = null;
        where.expiresAt = { gt: now };
      }
    }
    return this.prisma.findManyInManyPages({
      model: Prisma.ModelName.License,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: { where, orderBy: { createdAt: "desc" } },
    });
  }

  /**
   * List the caller's own licenses (newest first) with product metadata and
   * active device summaries. Scoped strictly by `ownerUserId`; never returns a
   * license owned by someone else.
   */
  async listSelfLicenses(ownerUserId: string): Promise<SelfLicenseView[]> {
    const licenses = await this.prisma.license.findMany({
      where: { ownerUserId },
      orderBy: { createdAt: "desc" },
      include: {
        product: true,
        devices: { where: { revokedAt: null }, orderBy: { boundAt: "desc" } },
      },
    });
    const now = new Date();
    return licenses.map((license) => ({
      licenseId: license.licenseId,
      productKey: license.product.productKey,
      displayName: license.product.displayName,
      status: licenseStatusOf(license, now),
      expiresAt: license.expiresAt,
      revokedAt: license.revokedAt,
      maxDevices: license.maxDevices,
      activeDevices: license.devices.length,
      devices: license.devices.map((device) => ({
        deviceId: device.deviceId,
        label: device.label,
        fingerprintPrefix: device.fingerprint.slice(0, 12),
        boundAt: device.boundAt,
        lastTokenIssuedAt: device.lastTokenIssuedAt,
      })),
    }));
  }

  async getLicense(licenseId: string): Promise<License> {
    const license = await this.prisma.license.findUnique({ where: { licenseId } });
    if (!license) {
      throw new NotFoundException(`License '${licenseId}' does not exist.`);
    }
    return license;
  }

  async createLicense(params: CreateLicenseInput): Promise<License> {
    const product = await this.prisma.licenseProduct.findUnique({ where: { id: params.productId } });
    if (!product) {
      throw new NotFoundException(`License product '${params.productId}' does not exist.`);
    }
    if (!product.isActive) {
      throw new BadRequestException(`License product '${product.productKey}' is inactive.`);
    }
    const ownerUserId = params.ownerUserId?.trim() || null;
    const entitlements = params.entitlements ?? [];
    const problems = licenseSettingsProblems({
      expiresAt: params.expiresAt,
      tokenTtlHours: params.tokenTtlHours,
      minAppVersion: params.minAppVersion,
      entitlements,
      maxDevices: params.maxDevices,
    });
    if (problems.length > 0) {
      throw new BadRequestException(problems.join("; "));
    }

    const license = await this.prisma.license.create({
      data: {
        productId: product.id,
        ownerUserId,
        expiresAt: params.expiresAt,
        tokenTtlHours: params.tokenTtlHours,
        minAppVersion: params.minAppVersion,
        entitlements,
        maxDevices: params.maxDevices,
      },
    });
    await this.auditLogService.record(LicenseAuditEvent.LICENSE_CREATED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.CREATE,
      resourceType: Prisma.ModelName.License,
      resourceId: license.licenseId,
      detail: { productId: product.id, ownerUserId, maxDevices: license.maxDevices },
    });
    return license;
  }

  async updateLicense(licenseId: string, params: UpdateLicenseInput): Promise<License> {
    const license = await this.getLicense(licenseId);
    if (license.revokedAt) {
      throw new BadRequestException("A revoked license cannot be updated.");
    }

    const data: Prisma.LicenseUpdateInput = {};
    if (params.expiresAt !== undefined) data.expiresAt = params.expiresAt;
    if (params.tokenTtlHours !== undefined) data.tokenTtlHours = params.tokenTtlHours;
    if (params.minAppVersion !== undefined) data.minAppVersion = params.minAppVersion;
    if (params.entitlements !== undefined) data.entitlements = params.entitlements;
    if (params.maxDevices !== undefined) data.maxDevices = params.maxDevices;
    if (Object.keys(data).length === 0) {
      throw new BadRequestException("No updatable field was provided.");
    }

    const problems = licenseSettingsProblems({
      expiresAt: params.expiresAt ?? license.expiresAt,
      tokenTtlHours: params.tokenTtlHours ?? license.tokenTtlHours,
      minAppVersion: params.minAppVersion ?? license.minAppVersion,
      entitlements: params.entitlements ?? license.entitlements,
      maxDevices: params.maxDevices ?? license.maxDevices,
    });
    if (problems.length > 0) {
      throw new BadRequestException(problems.join("; "));
    }
    if (params.maxDevices !== undefined) {
      const activeDevices = await this.prisma.licenseDevice.count({
        where: { licenseId, revokedAt: null },
      });
      if (params.maxDevices < activeDevices) {
        throw new BadRequestException(
          `maxDevices (${params.maxDevices}) cannot be lower than the ${activeDevices} active device(s) on this license.`,
        );
      }
    }

    const updated = await this.prisma.license.update({ where: { licenseId }, data });
    await this.auditLogService.record(LicenseAuditEvent.LICENSE_UPDATED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.UPDATE,
      resourceType: Prisma.ModelName.License,
      resourceId: updated.licenseId,
      detail: {
        expiresAt: updated.expiresAt.toISOString(),
        tokenTtlHours: updated.tokenTtlHours,
        minAppVersion: updated.minAppVersion,
        maxDevices: updated.maxDevices,
      },
    });
    return updated;
  }

  /** Revoke a whole license and its active devices; already revoked is returned unchanged. */
  async revokeLicense(licenseId: string, params: { actorId: string }): Promise<License> {
    const license = await this.getLicense(licenseId);
    if (license.revokedAt) {
      return license;
    }

    const revokedAt = new Date();
    const [updated] = await this.prisma.$transaction([
      this.prisma.license.update({ where: { licenseId }, data: { revokedAt } }),
      this.prisma.licenseDevice.updateMany({
        where: { licenseId, revokedAt: null },
        data: { revokedAt },
      }),
    ]);
    await this.auditLogService.record(LicenseAuditEvent.LICENSE_REVOKED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.REVOKE,
      resourceType: Prisma.ModelName.License,
      resourceId: licenseId,
      detail: { productId: license.productId },
    });
    return updated;
  }

  // --- Devices -----------------------------------------------------------------

  async listDevices(
    licenseId: string,
    query: { page?: number; pageSize?: number },
  ): Promise<CommonListResponseDto<LicenseDevice>> {
    await this.getLicense(licenseId);
    return this.prisma.findManyInManyPages({
      model: Prisma.ModelName.LicenseDevice,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: { where: { licenseId }, orderBy: { boundAt: "desc" } },
    });
  }

  async getDevice(licenseId: string, deviceId: string): Promise<LicenseDevice> {
    const device = await this.prisma.licenseDevice.findUnique({ where: { deviceId } });
    if (!device || device.licenseId !== licenseId) {
      throw new NotFoundException(`Device '${deviceId}' does not exist on license '${licenseId}'.`);
    }
    return device;
  }

  async bindDevice(licenseId: string, params: BindDeviceInput): Promise<LicenseDevice> {
    const fingerprint = params.fingerprint.trim();
    if (!fingerprint) {
      throw new BadRequestException("fingerprint must not be empty.");
    }
    const label = params.label?.trim() || null;

    const device = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const license = await tx.license.findUnique({ where: { licenseId } });
      if (!license) {
        throw new NotFoundException(`License '${licenseId}' does not exist.`);
      }
      if (license.revokedAt) {
        throw new BadRequestException("A revoked license cannot bind devices.");
      }
      if (license.expiresAt <= new Date()) {
        throw new BadRequestException("An expired license cannot bind devices.");
      }
      const existing = await tx.licenseDevice.findFirst({
        where: { licenseId, fingerprint, revokedAt: null },
      });
      if (existing) {
        throw new ConflictException(`Fingerprint is already bound to active device '${existing.deviceId}'.`);
      }
      const activeDevices = await tx.licenseDevice.count({ where: { licenseId, revokedAt: null } });
      if (activeDevices >= license.maxDevices) {
        throw new BadRequestException(
          `License '${licenseId}' has reached its maxDevices limit (${license.maxDevices}).`,
        );
      }
      return tx.licenseDevice.create({ data: { licenseId, fingerprint, label } });
    });

    await this.auditLogService.record(LicenseAuditEvent.DEVICE_BOUND, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.CREATE,
      resourceType: Prisma.ModelName.LicenseDevice,
      resourceId: device.deviceId,
      detail: { licenseId },
    });
    return device;
  }

  async revokeDevice(licenseId: string, deviceId: string, params: { actorId: string }): Promise<LicenseDevice> {
    const device = await this.getDevice(licenseId, deviceId);
    if (device.revokedAt) {
      return device;
    }
    const updated = await this.prisma.licenseDevice.update({
      where: { deviceId },
      data: { revokedAt: new Date() },
    });
    await this.auditLogService.record(LicenseAuditEvent.DEVICE_REVOKED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.REVOKE,
      resourceType: Prisma.ModelName.LicenseDevice,
      resourceId: deviceId,
      detail: { licenseId },
    });
    return updated;
  }

  // --- Tokens ----------------------------------------------------------------

  /** Issue a token for an existing device; the device's license/product/key are derived. */
  async issueToken(params: { actorId: string; deviceId: string; keyWrap?: string }): Promise<IssuedLicenseToken> {
    const keyWrap = params.keyWrap ?? "";
    if (!isValidKeyWrap(keyWrap)) {
      throw new BadRequestException("keyWrap must be empty or base64url (no padding) decoding to exactly 32 bytes.");
    }
    const device = await this.prisma.licenseDevice.findUnique({
      where: { deviceId: params.deviceId },
      include: { license: { include: { product: true } } },
    });
    if (!device) {
      throw new NotFoundException(`Device '${params.deviceId}' does not exist.`);
    }

    const signed = await this.signDeviceToken({
      device,
      license: device.license,
      product: device.license.product,
      keyWrap,
    });
    await this.auditLogService.record(LicenseAuditEvent.TOKEN_ISSUED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.ISSUE,
      resourceType: Prisma.ModelName.License,
      resourceId: device.license.licenseId,
      detail: { deviceId: device.deviceId },
    });
    return this.toIssuedToken(signed.token, signed.claims);
  }

  /**
   * Self-service activation, renewal and plan application (Bearer session): the
   * caller submits the machine fingerprint for one of their own licenses. The
   * device is bound on first use and reused afterwards; every call returns a
   * freshly signed token.
   *
   * When `term` is present the caller's license for the product is provisioned
   * or extended first: an existing live or expired (never revoked) license is
   * extended by the term, and a caller with no license gets one created with the
   * self-service provisioning defaults. A revoked license is never reopened.
   */
  async issueSelfToken(params: IssueSelfTokenInput): Promise<IssuedLicenseToken> {
    const fingerprint = params.fingerprint.trim();
    if (!fingerprint) {
      throw new BadRequestException("fingerprint must not be empty.");
    }
    const keyWrap = params.keyWrap ?? "";
    if (!isValidKeyWrap(keyWrap)) {
      throw new BadRequestException("keyWrap must be empty or base64url (no padding) decoding to exactly 32 bytes.");
    }
    const term = params.term;
    if (term !== undefined && !isLicenseTerm(term)) {
      throw new BadRequestException(`Unsupported term '${term}'.`);
    }
    const product = await this.prisma.licenseProduct.findUnique({ where: { productKey: params.productKey } });
    if (!product) {
      throw new NotFoundException(`License product '${params.productKey}' does not exist.`);
    }

    let license: License | null;
    if (params.licenseId) {
      license = await this.prisma.license.findUnique({ where: { licenseId: params.licenseId } });
      // Scope is enforced by the check below: a license owned by someone else
      // (or for another product) is indistinguishable from a missing one.
      if (!license || license.ownerUserId !== params.ownerUserId || license.productId !== product.id) {
        throw new NotFoundException(`No license for product '${params.productKey}' belongs to the current user.`);
      }
    } else {
      license = await this.prisma.license.findFirst({
        where: { ownerUserId: params.ownerUserId, productId: product.id, revokedAt: null },
        orderBy: { createdAt: "desc" },
      });
    }

    if (term !== undefined) {
      if (!product.isActive) {
        throw new BadRequestException(`License product '${product.productKey}' is inactive.`);
      }
      license = await this.provisionSelfLicense({ ownerUserId: params.ownerUserId, product, term, license });
    } else {
      if (!license) {
        throw new NotFoundException(`No license for product '${params.productKey}' belongs to the current user.`);
      }
      if (license.revokedAt) {
        throw new BadRequestException(`License '${license.licenseId}' is revoked and cannot issue tokens.`);
      }
      if (license.expiresAt <= new Date()) {
        throw new BadRequestException(`License '${license.licenseId}' has expired.`);
      }
      if (!product.isActive) {
        throw new BadRequestException(`License product '${product.productKey}' is inactive.`);
      }
    }

    let device = await this.prisma.licenseDevice.findFirst({
      where: { licenseId: license.licenseId, fingerprint, revokedAt: null },
    });
    let refreshed = true;
    if (!device) {
      const activeDevices = await this.prisma.licenseDevice.count({
        where: { licenseId: license.licenseId, revokedAt: null },
      });
      if (activeDevices >= license.maxDevices) {
        throw new BadRequestException(
          `License '${license.licenseId}' has reached its maxDevices limit (${license.maxDevices}).`,
        );
      }
      device = await this.prisma.licenseDevice.create({
        data: { licenseId: license.licenseId, fingerprint, label: params.label?.trim() || null },
      });
      refreshed = false;
      await this.auditLogService.record(LicenseAuditEvent.DEVICE_BOUND, {
        actorType: AuditActorType.USER,
        actorId: params.ownerUserId,
        action: AuditAction.CREATE,
        resourceType: Prisma.ModelName.LicenseDevice,
        resourceId: device.deviceId,
        detail: { licenseId: license.licenseId },
      });
    }

    const signed = await this.signDeviceToken({ device, license, product, keyWrap });
    await this.auditLogService.record(refreshed ? LicenseAuditEvent.TOKEN_REFRESHED : LicenseAuditEvent.TOKEN_ISSUED, {
      actorType: AuditActorType.USER,
      actorId: params.ownerUserId,
      action: AuditAction.ISSUE,
      resourceType: Prisma.ModelName.License,
      resourceId: license.licenseId,
      detail: { deviceId: device.deviceId },
    });
    return this.toIssuedToken(signed.token, signed.claims);
  }

  /**
   * Applies a self-service term: extends the caller's existing license by the
   * term, or creates one with the provisioning defaults. Signing capability is
   * checked before any write so missing key material leaves no mutated license.
   */
  private async provisionSelfLicense(params: {
    ownerUserId: string;
    product: LicenseProduct;
    term: LicenseTermValue;
    license: License | null;
  }): Promise<License> {
    const { ownerUserId, product, term, license } = params;
    const now = new Date();
    if (license) {
      if (license.revokedAt) {
        throw new BadRequestException(`License '${license.licenseId}' is revoked and cannot be reopened.`);
      }
      await this.tokenSigner.assertProductCanSign(product);
      const expiresAt = expiryForTerm(term, license.expiresAt, now);
      const updated = await this.prisma.license.update({
        where: { licenseId: license.licenseId },
        data: { expiresAt },
      });
      await this.auditLogService.record(LicenseAuditEvent.LICENSE_UPDATED, {
        actorType: AuditActorType.USER,
        actorId: ownerUserId,
        action: AuditAction.UPDATE,
        resourceType: Prisma.ModelName.License,
        resourceId: updated.licenseId,
        detail: { expiresAt: expiresAt.toISOString(), term },
      });
      return updated;
    }

    // The implicit lookup filters revoked licenses out; a caller whose only
    // license was revoked must not mint a fresh one by applying again.
    const revoked = await this.prisma.license.findFirst({
      where: { ownerUserId, productId: product.id, revokedAt: { not: null } },
    });
    if (revoked) {
      throw new BadRequestException(
        `License '${revoked.licenseId}' is revoked and cannot be reopened by self-service provisioning.`,
      );
    }
    await this.tokenSigner.assertProductCanSign(product);
    const expiresAt = expiryForTerm(term, null, now);
    const created = await this.prisma.license.create({
      data: {
        productId: product.id,
        ownerUserId,
        expiresAt,
        tokenTtlHours: LICENSE_SELF_PROVISION_DEFAULTS.tokenTtlHours,
        minAppVersion: LICENSE_SELF_PROVISION_DEFAULTS.minAppVersion,
        entitlements: [...LICENSE_SELF_PROVISION_DEFAULTS.entitlements],
        maxDevices: LICENSE_SELF_PROVISION_DEFAULTS.maxDevices,
      },
    });
    await this.auditLogService.record(LicenseAuditEvent.LICENSE_CREATED, {
      actorType: AuditActorType.USER,
      actorId: ownerUserId,
      action: AuditAction.CREATE,
      resourceType: Prisma.ModelName.License,
      resourceId: created.licenseId,
      detail: { productId: product.id, ownerUserId, maxDevices: created.maxDevices, term },
    });
    return created;
  }

  /**
   * Sign a token for one device. `issuedAt` is nudged past the device's previous
   * issuance so a renewal always yields a different token string, even when
   * two calls land in the same epoch second.
   */
  private async signDeviceToken(params: {
    device: LicenseDevice;
    license: License;
    product: LicenseProduct;
    keyWrap: string;
  }): Promise<{ token: string; claims: LicenseTokenClaims }> {
    const { device, license, product } = params;
    if (device.revokedAt) {
      throw new BadRequestException(`Device '${device.deviceId}' is revoked and cannot receive a token.`);
    }
    if (license.revokedAt) {
      throw new BadRequestException(`License '${license.licenseId}' is revoked and cannot issue tokens.`);
    }
    if (!product.isActive) {
      throw new BadRequestException(`License product '${product.productKey}' is inactive.`);
    }
    const now = new Date();
    if (license.expiresAt <= now) {
      throw new BadRequestException(`License '${license.licenseId}' has expired.`);
    }

    const issuedAtSeconds = nextIssuedAtSeconds(device.lastTokenIssuedAt, now);
    const signed = await this.tokenSigner.signForDevice({
      product,
      license,
      device,
      keyWrap: params.keyWrap,
      issuedAtSeconds,
    });
    await this.prisma.licenseDevice.update({
      where: { deviceId: device.deviceId },
      data: { lastTokenIssuedAt: new Date(issuedAtSeconds * 1000) },
    });
    return signed;
  }

  private toIssuedToken(token: string, claims: LicenseTokenClaims): IssuedLicenseToken {
    return {
      token,
      licenseId: claims.licenseId,
      deviceId: claims.deviceId,
      fingerprint: claims.fingerprint,
      issuedAt: claims.issuedAt,
      expiresAt: claims.expiresAt,
      tokenTtlHours: claims.tokenTtlHours,
      minAppVersion: claims.minAppVersion,
      entitlements: claims.entitlements,
    };
  }
}

/** Epoch seconds for the next token: strictly later than the device's last issuance. */
function nextIssuedAtSeconds(lastTokenIssuedAt: Date | null, now: Date): number {
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (!lastTokenIssuedAt) return nowSeconds;
  const lastSeconds = Math.floor(lastTokenIssuedAt.getTime() / 1000);
  return nowSeconds <= lastSeconds ? lastSeconds + 1 : nowSeconds;
}
