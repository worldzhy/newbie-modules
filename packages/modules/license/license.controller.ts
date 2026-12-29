import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UnauthorizedException } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { PermissionAction, Prisma } from "@generated/prisma/client";
import { RequireOwner } from "@modules/security/authorization/require-owner.decorator";
import { RequirePermission } from "@modules/security/authorization/require-permission.decorator";
import { UserRequest } from "@modules/security/security.interface";
import {
  BindLicenseDeviceRequestDto,
  CreateLicenseProductRequestDto,
  CreateLicenseRequestDto,
  IssueLicenseTokenRequestDto,
  IssueSelfLicenseTokenRequestDto,
  LicenseProductResponseDto,
  LicenseResponseDto,
  LicenseDeviceResponseDto,
  LicenseTokenResponseDto,
  ListLicenseProductsRequestDto,
  ListLicenseProductsResponseDto,
  ListLicensesRequestDto,
  ListLicensesResponseDto,
  ListLicenseDevicesRequestDto,
  ListLicenseDevicesResponseDto,
  SelfLicenseResponseDto,
  UpdateLicenseProductRequestDto,
  UpdateLicenseRequestDto,
} from "./license.dto";
import { LicenseService } from "./license.service";

/** Controller-side scope resolution: a missing identity is a 401, never a wildcard. */
function requireUserId(req: UserRequest): string {
  const userId = req.user?.userId;
  if (!userId) {
    throw new UnauthorizedException("Authentication is required.");
  }
  return userId;
}

/**
 * License management and self-service surface (ADR-103 D4).
 *
 * Permission decisions live here only: admin routes carry
 * `@RequirePermission(..., Prisma.ModelName.License*)`, self-service routes
 * carry `@RequireOwner()` and pass the resolved caller id to the service as the
 * scope. The service never reads the request and never throws 403.
 */
@ApiTags("License")
@ApiBearerAuth()
@Controller()
export class LicenseController {
  constructor(private readonly licenseService: LicenseService) {}

  // --- License products ------------------------------------------------------

  @Get("license-products")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.LicenseProduct)
  @ApiOperation({ summary: "List license products" })
  @ApiResponse({ status: 200, type: ListLicenseProductsResponseDto })
  listProducts(@Query() query: ListLicenseProductsRequestDto): Promise<ListLicenseProductsResponseDto> {
    return this.licenseService.listProducts(query);
  }

  @Post("license-products")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.LicenseProduct)
  @ApiOperation({ summary: "Register a license product" })
  @ApiResponse({ status: 201, type: LicenseProductResponseDto })
  createProduct(
    @Req() req: UserRequest,
    @Body() body: CreateLicenseProductRequestDto,
  ): Promise<LicenseProductResponseDto> {
    return this.licenseService.createProduct({
      actorId: requireUserId(req),
      productKey: body.productKey,
      displayName: body.displayName,
      tokenFormat: body.tokenFormat,
    });
  }

  @Get("license-products/:productKey")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.LicenseProduct)
  @ApiOperation({ summary: "Get one license product" })
  @ApiResponse({ status: 200, type: LicenseProductResponseDto })
  getProduct(@Param("productKey") productKey: string): Promise<LicenseProductResponseDto> {
    return this.licenseService.getProduct(productKey);
  }

  @Patch("license-products/:productKey")
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.LicenseProduct)
  @ApiOperation({ summary: "Update a license product's display name or active flag" })
  @ApiResponse({ status: 200, type: LicenseProductResponseDto })
  updateProduct(
    @Req() req: UserRequest,
    @Param("productKey") productKey: string,
    @Body() body: UpdateLicenseProductRequestDto,
  ): Promise<LicenseProductResponseDto> {
    return this.licenseService.updateProduct(productKey, {
      actorId: requireUserId(req),
      displayName: body.displayName,
      isActive: body.isActive,
    });
  }

  // --- Licenses --------------------------------------------------------------

  @Get("licenses")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.License)
  @ApiOperation({ summary: "List licenses" })
  @ApiResponse({ status: 200, type: ListLicensesResponseDto })
  listLicenses(@Query() query: ListLicensesRequestDto): Promise<ListLicensesResponseDto> {
    return this.licenseService.listLicenses(query);
  }

  @Post("licenses")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.License)
  @ApiOperation({ summary: "Create a license for a product" })
  @ApiResponse({ status: 201, type: LicenseResponseDto })
  createLicense(@Req() req: UserRequest, @Body() body: CreateLicenseRequestDto): Promise<LicenseResponseDto> {
    return this.licenseService.createLicense({
      actorId: requireUserId(req),
      productId: body.productId,
      ownerUserId: body.ownerUserId,
      expiresAt: new Date(body.expiresAt),
      tokenTtlHours: body.tokenTtlHours,
      minAppVersion: body.minAppVersion,
      entitlements: body.entitlements,
      maxDevices: body.maxDevices,
    });
  }

  @Get("licenses/self")
  @RequireOwner()
  @ApiOperation({ summary: "List licenses owned by the caller with product and active device summary" })
  @ApiResponse({ status: 200, type: SelfLicenseResponseDto, isArray: true })
  listSelfLicenses(@Req() req: UserRequest): Promise<SelfLicenseResponseDto[]> {
    return this.licenseService.listSelfLicenses(requireUserId(req));
  }

  @Get("licenses/:licenseId")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.License)
  @ApiOperation({ summary: "Get one license" })
  @ApiResponse({ status: 200, type: LicenseResponseDto })
  getLicense(@Param("licenseId") licenseId: string): Promise<LicenseResponseDto> {
    return this.licenseService.getLicense(licenseId);
  }

  @Patch("licenses/:licenseId")
  @RequirePermission(PermissionAction.Update, Prisma.ModelName.License)
  @ApiOperation({ summary: "Update a license's expiry, TTL, version floor, entitlements or device cap" })
  @ApiResponse({ status: 200, type: LicenseResponseDto })
  updateLicense(
    @Req() req: UserRequest,
    @Param("licenseId") licenseId: string,
    @Body() body: UpdateLicenseRequestDto,
  ): Promise<LicenseResponseDto> {
    return this.licenseService.updateLicense(licenseId, {
      actorId: requireUserId(req),
      expiresAt: body.expiresAt === undefined ? undefined : new Date(body.expiresAt),
      tokenTtlHours: body.tokenTtlHours,
      minAppVersion: body.minAppVersion,
      entitlements: body.entitlements,
      maxDevices: body.maxDevices,
    });
  }

  @Delete("licenses/:licenseId")
  @RequirePermission(PermissionAction.Delete, Prisma.ModelName.License)
  @ApiOperation({ summary: "Revoke a license and its active devices" })
  @ApiResponse({ status: 200, type: LicenseResponseDto })
  revokeLicense(@Req() req: UserRequest, @Param("licenseId") licenseId: string): Promise<LicenseResponseDto> {
    return this.licenseService.revokeLicense(licenseId, { actorId: requireUserId(req) });
  }

  // --- Devices -----------------------------------------------------------------

  @Get("licenses/:licenseId/devices")
  @RequirePermission(PermissionAction.List, Prisma.ModelName.LicenseDevice)
  @ApiOperation({ summary: "List devices of one license" })
  @ApiResponse({ status: 200, type: ListLicenseDevicesResponseDto })
  listDevices(
    @Param("licenseId") licenseId: string,
    @Query() query: ListLicenseDevicesRequestDto,
  ): Promise<ListLicenseDevicesResponseDto> {
    return this.licenseService.listDevices(licenseId, query);
  }

  @Post("licenses/:licenseId/devices")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.LicenseDevice)
  @ApiOperation({ summary: "Bind a device to a machine fingerprint" })
  @ApiResponse({ status: 201, type: LicenseDeviceResponseDto })
  bindDevice(
    @Req() req: UserRequest,
    @Param("licenseId") licenseId: string,
    @Body() body: BindLicenseDeviceRequestDto,
  ): Promise<LicenseDeviceResponseDto> {
    return this.licenseService.bindDevice(licenseId, {
      actorId: requireUserId(req),
      fingerprint: body.fingerprint,
      label: body.label,
    });
  }

  @Get("licenses/:licenseId/devices/:deviceId")
  @RequirePermission(PermissionAction.Get, Prisma.ModelName.LicenseDevice)
  @ApiOperation({ summary: "Get one device of a license" })
  @ApiResponse({ status: 200, type: LicenseDeviceResponseDto })
  getDevice(
    @Param("licenseId") licenseId: string,
    @Param("deviceId") deviceId: string,
  ): Promise<LicenseDeviceResponseDto> {
    return this.licenseService.getDevice(licenseId, deviceId);
  }

  @Delete("licenses/:licenseId/devices/:deviceId")
  @RequirePermission(PermissionAction.Delete, Prisma.ModelName.LicenseDevice)
  @ApiOperation({ summary: "Revoke one device" })
  @ApiResponse({ status: 200, type: LicenseDeviceResponseDto })
  revokeDevice(
    @Req() req: UserRequest,
    @Param("licenseId") licenseId: string,
    @Param("deviceId") deviceId: string,
  ): Promise<LicenseDeviceResponseDto> {
    return this.licenseService.revokeDevice(licenseId, deviceId, { actorId: requireUserId(req) });
  }

  // --- Tokens ----------------------------------------------------------------

  @Post("license-tokens")
  @RequirePermission(PermissionAction.Create, Prisma.ModelName.License)
  @ApiOperation({ summary: "Issue a signed license token for an existing device" })
  @ApiResponse({ status: 201, type: LicenseTokenResponseDto })
  issueToken(@Req() req: UserRequest, @Body() body: IssueLicenseTokenRequestDto): Promise<LicenseTokenResponseDto> {
    return this.licenseService.issueToken({
      actorId: requireUserId(req),
      deviceId: body.deviceId,
      keyWrap: body.keyWrap,
    });
  }

  /**
   * Self-service activation / renewal: the authenticated caller submits a
   * machine fingerprint for their own license and receives a signed token.
   * The caller identity resolved here is the only scope the service receives.
   */
  @Post("license-tokens/self")
  @RequireOwner()
  @ApiOperation({ summary: "Bind or reuse a device for the caller's license and issue a signed token" })
  @ApiResponse({ status: 201, type: LicenseTokenResponseDto })
  issueSelfToken(
    @Req() req: UserRequest,
    @Body() body: IssueSelfLicenseTokenRequestDto,
  ): Promise<LicenseTokenResponseDto> {
    return this.licenseService.issueSelfToken({
      ownerUserId: requireUserId(req),
      productKey: body.productKey,
      licenseId: body.licenseId,
      fingerprint: body.fingerprint,
      label: body.label,
      keyWrap: body.keyWrap,
      term: body.term,
    });
  }
}
