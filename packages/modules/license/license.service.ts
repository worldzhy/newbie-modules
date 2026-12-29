import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import type { CommonListResponseDto } from "@devbie/newbie/common.dto";
import { Prisma, type License, type LicenseProduct, type LicenseSeat } from "@generated/prisma/client";
import { AuditAction, AuditActorType, AuditLogService } from "@modules/audit/audit-log.service";
import {
  DEFAULT_LICENSE_TOKEN_FORMAT,
  LICENSE_TOKEN_FORMATS,
  LicenseAuditEvent,
  type LicenseTokenFormatValue,
} from "./license.constants";
import type { LicenseTokenClaims } from "./license-token-claims";
import { LicenseTokenSigner } from "./license-token-signer";
import { isValidKeyWrap, isValidProductKey, licenseSettingsProblems } from "./license-validators";

export interface IssuedLicenseToken {
  token: string;
  licenseId: string;
  seatId: string;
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
  maxSeats: number;
}

export interface UpdateLicenseInput {
  actorId: string;
  expiresAt?: Date;
  tokenTtlHours?: number;
  minAppVersion?: string;
  entitlements?: string[];
  maxSeats?: number;
}

export interface BindSeatInput {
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
  }): Promise<CommonListResponseDto<License>> {
    const where: Prisma.LicenseWhereInput = {};
    if (query.productId) where.productId = query.productId;
    if (query.ownerUserId) where.ownerUserId = query.ownerUserId;
    return this.prisma.findManyInManyPages({
      model: Prisma.ModelName.License,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: { where, orderBy: { createdAt: "desc" } },
    });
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
      maxSeats: params.maxSeats,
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
        maxSeats: params.maxSeats,
      },
    });
    await this.auditLogService.record(LicenseAuditEvent.LICENSE_CREATED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.CREATE,
      resourceType: Prisma.ModelName.License,
      resourceId: license.licenseId,
      detail: { productId: product.id, ownerUserId, maxSeats: license.maxSeats },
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
    if (params.maxSeats !== undefined) data.maxSeats = params.maxSeats;
    if (Object.keys(data).length === 0) {
      throw new BadRequestException("No updatable field was provided.");
    }

    const problems = licenseSettingsProblems({
      expiresAt: params.expiresAt ?? license.expiresAt,
      tokenTtlHours: params.tokenTtlHours ?? license.tokenTtlHours,
      minAppVersion: params.minAppVersion ?? license.minAppVersion,
      entitlements: params.entitlements ?? license.entitlements,
      maxSeats: params.maxSeats ?? license.maxSeats,
    });
    if (problems.length > 0) {
      throw new BadRequestException(problems.join("; "));
    }
    if (params.maxSeats !== undefined) {
      const activeSeats = await this.prisma.licenseSeat.count({
        where: { licenseId, revokedAt: null },
      });
      if (params.maxSeats < activeSeats) {
        throw new BadRequestException(
          `maxSeats (${params.maxSeats}) cannot be lower than the ${activeSeats} active seat(s) on this license.`,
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
        maxSeats: updated.maxSeats,
      },
    });
    return updated;
  }

  /** Revoke a whole license and its active seats; already revoked is returned unchanged. */
  async revokeLicense(licenseId: string, params: { actorId: string }): Promise<License> {
    const license = await this.getLicense(licenseId);
    if (license.revokedAt) {
      return license;
    }

    const revokedAt = new Date();
    const [updated] = await this.prisma.$transaction([
      this.prisma.license.update({ where: { licenseId }, data: { revokedAt } }),
      this.prisma.licenseSeat.updateMany({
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

  // --- Seats -----------------------------------------------------------------

  async listSeats(
    licenseId: string,
    query: { page?: number; pageSize?: number },
  ): Promise<CommonListResponseDto<LicenseSeat>> {
    await this.getLicense(licenseId);
    return this.prisma.findManyInManyPages({
      model: Prisma.ModelName.LicenseSeat,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: { where: { licenseId }, orderBy: { boundAt: "desc" } },
    });
  }

  async getSeat(licenseId: string, seatId: string): Promise<LicenseSeat> {
    const seat = await this.prisma.licenseSeat.findUnique({ where: { seatId } });
    if (!seat || seat.licenseId !== licenseId) {
      throw new NotFoundException(`Seat '${seatId}' does not exist on license '${licenseId}'.`);
    }
    return seat;
  }

  async bindSeat(licenseId: string, params: BindSeatInput): Promise<LicenseSeat> {
    const fingerprint = params.fingerprint.trim();
    if (!fingerprint) {
      throw new BadRequestException("fingerprint must not be empty.");
    }
    const label = params.label?.trim() || null;

    const seat = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const license = await tx.license.findUnique({ where: { licenseId } });
      if (!license) {
        throw new NotFoundException(`License '${licenseId}' does not exist.`);
      }
      if (license.revokedAt) {
        throw new BadRequestException("A revoked license cannot bind seats.");
      }
      if (license.expiresAt <= new Date()) {
        throw new BadRequestException("An expired license cannot bind seats.");
      }
      const existing = await tx.licenseSeat.findFirst({
        where: { licenseId, fingerprint, revokedAt: null },
      });
      if (existing) {
        throw new ConflictException(`Fingerprint is already bound to active seat '${existing.seatId}'.`);
      }
      const activeSeats = await tx.licenseSeat.count({ where: { licenseId, revokedAt: null } });
      if (activeSeats >= license.maxSeats) {
        throw new BadRequestException(`License '${licenseId}' has reached its maxSeats limit (${license.maxSeats}).`);
      }
      return tx.licenseSeat.create({ data: { licenseId, fingerprint, label } });
    });

    await this.auditLogService.record(LicenseAuditEvent.SEAT_BOUND, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.CREATE,
      resourceType: Prisma.ModelName.LicenseSeat,
      resourceId: seat.seatId,
      detail: { licenseId },
    });
    return seat;
  }

  async revokeSeat(licenseId: string, seatId: string, params: { actorId: string }): Promise<LicenseSeat> {
    const seat = await this.getSeat(licenseId, seatId);
    if (seat.revokedAt) {
      return seat;
    }
    const updated = await this.prisma.licenseSeat.update({
      where: { seatId },
      data: { revokedAt: new Date() },
    });
    await this.auditLogService.record(LicenseAuditEvent.SEAT_REVOKED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.REVOKE,
      resourceType: Prisma.ModelName.LicenseSeat,
      resourceId: seatId,
      detail: { licenseId },
    });
    return updated;
  }

  // --- Tokens ----------------------------------------------------------------

  /** Issue a token for an existing seat; the seat's license/product/key are derived. */
  async issueToken(params: { actorId: string; seatId: string; keyWrap?: string }): Promise<IssuedLicenseToken> {
    const keyWrap = params.keyWrap ?? "";
    if (!isValidKeyWrap(keyWrap)) {
      throw new BadRequestException("keyWrap must be empty or base64url (no padding) decoding to exactly 32 bytes.");
    }
    const seat = await this.prisma.licenseSeat.findUnique({
      where: { seatId: params.seatId },
      include: { license: { include: { product: true } } },
    });
    if (!seat) {
      throw new NotFoundException(`Seat '${params.seatId}' does not exist.`);
    }

    const signed = await this.signSeatToken({
      seat,
      license: seat.license,
      product: seat.license.product,
      keyWrap,
    });
    await this.auditLogService.record(LicenseAuditEvent.TOKEN_ISSUED, {
      actorType: AuditActorType.USER,
      actorId: params.actorId,
      action: AuditAction.ISSUE,
      resourceType: Prisma.ModelName.License,
      resourceId: seat.license.licenseId,
      detail: { seatId: seat.seatId },
    });
    return this.toIssuedToken(signed.token, signed.claims);
  }

  /**
   * Self-service activation and renewal (Bearer session): the caller submits
   * the machine fingerprint for one of their own licenses. The seat is bound on
   * first use and reused afterwards; every call returns a freshly signed token.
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
    const product = await this.prisma.licenseProduct.findUnique({ where: { productKey: params.productKey } });
    if (!product) {
      throw new NotFoundException(`License product '${params.productKey}' does not exist.`);
    }

    const license = params.licenseId
      ? await this.prisma.license.findUnique({
          where: { licenseId: params.licenseId },
          include: { product: true },
        })
      : await this.prisma.license.findFirst({
          where: { ownerUserId: params.ownerUserId, productId: product.id, revokedAt: null },
          orderBy: { createdAt: "desc" },
          include: { product: true },
        });
    // Scope is enforced by the query: a license owned by someone else (or for
    // another product) is indistinguishable from a missing one.
    if (!license || license.ownerUserId !== params.ownerUserId || license.productId !== product.id) {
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

    let seat = await this.prisma.licenseSeat.findFirst({
      where: { licenseId: license.licenseId, fingerprint, revokedAt: null },
    });
    let refreshed = true;
    if (!seat) {
      const activeSeats = await this.prisma.licenseSeat.count({
        where: { licenseId: license.licenseId, revokedAt: null },
      });
      if (activeSeats >= license.maxSeats) {
        throw new BadRequestException(
          `License '${license.licenseId}' has reached its maxSeats limit (${license.maxSeats}).`,
        );
      }
      seat = await this.prisma.licenseSeat.create({
        data: { licenseId: license.licenseId, fingerprint, label: params.label?.trim() || null },
      });
      refreshed = false;
      await this.auditLogService.record(LicenseAuditEvent.SEAT_BOUND, {
        actorType: AuditActorType.USER,
        actorId: params.ownerUserId,
        action: AuditAction.CREATE,
        resourceType: Prisma.ModelName.LicenseSeat,
        resourceId: seat.seatId,
        detail: { licenseId: license.licenseId },
      });
    }

    const signed = await this.signSeatToken({ seat, license, product, keyWrap });
    await this.auditLogService.record(refreshed ? LicenseAuditEvent.TOKEN_REFRESHED : LicenseAuditEvent.TOKEN_ISSUED, {
      actorType: AuditActorType.USER,
      actorId: params.ownerUserId,
      action: AuditAction.ISSUE,
      resourceType: Prisma.ModelName.License,
      resourceId: license.licenseId,
      detail: { seatId: seat.seatId },
    });
    return this.toIssuedToken(signed.token, signed.claims);
  }

  /**
   * Sign a token for one seat. `issuedAt` is nudged past the seat's previous
   * issuance so a renewal always yields a different token string, even when
   * two calls land in the same epoch second.
   */
  private async signSeatToken(params: {
    seat: LicenseSeat;
    license: License;
    product: LicenseProduct;
    keyWrap: string;
  }): Promise<{ token: string; claims: LicenseTokenClaims }> {
    const { seat, license, product } = params;
    if (seat.revokedAt) {
      throw new BadRequestException(`Seat '${seat.seatId}' is revoked and cannot receive a token.`);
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

    const issuedAtSeconds = nextIssuedAtSeconds(seat.lastTokenIssuedAt, now);
    const signed = await this.tokenSigner.signForSeat({
      product,
      license,
      seat,
      keyWrap: params.keyWrap,
      issuedAtSeconds,
    });
    await this.prisma.licenseSeat.update({
      where: { seatId: seat.seatId },
      data: { lastTokenIssuedAt: new Date(issuedAtSeconds * 1000) },
    });
    return signed;
  }

  private toIssuedToken(token: string, claims: LicenseTokenClaims): IssuedLicenseToken {
    return {
      token,
      licenseId: claims.licenseId,
      seatId: claims.seatId,
      fingerprint: claims.fingerprint,
      issuedAt: claims.issuedAt,
      expiresAt: claims.expiresAt,
      tokenTtlHours: claims.tokenTtlHours,
      minAppVersion: claims.minAppVersion,
      entitlements: claims.entitlements,
    };
  }
}

/** Epoch seconds for the next token: strictly later than the seat's last issuance. */
function nextIssuedAtSeconds(lastTokenIssuedAt: Date | null, now: Date): number {
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (!lastTokenIssuedAt) return nowSeconds;
  const lastSeconds = Math.floor(lastTokenIssuedAt.getTime() / 1000);
  return nowSeconds <= lastSeconds ? lastSeconds + 1 : nowSeconds;
}
