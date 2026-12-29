import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { CommonListRequestDto, CommonListResponseDto } from "@devbie/newbie/common.dto";
import {
  LICENSE_MIN_APP_VERSION_PATTERN,
  LICENSE_PRODUCT_KEY_MAX_LENGTH,
  LICENSE_PRODUCT_KEY_PATTERN,
  LICENSE_TOKEN_FORMATS,
  LICENSE_TOKEN_TTL_HOURS_MAX,
} from "./license.constants";

// --- License products --------------------------------------------------------

export class CreateLicenseProductRequestDto {
  @ApiProperty({
    type: String,
    example: "example-product",
    description: "Immutable lowercase product key (hyphen-separated words)",
    maxLength: LICENSE_PRODUCT_KEY_MAX_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(LICENSE_PRODUCT_KEY_MAX_LENGTH)
  @Matches(LICENSE_PRODUCT_KEY_PATTERN)
  productKey!: string;

  @ApiProperty({ type: String, example: "Example Product", maxLength: 128 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  displayName!: string;

  @ApiPropertyOptional({
    enum: LICENSE_TOKEN_FORMATS,
    description: "Token wire format; selects the codec (defaults to ED25519_JSON_V1)",
  })
  @IsOptional()
  @IsIn(LICENSE_TOKEN_FORMATS as unknown as string[])
  tokenFormat?: string;
}

export class UpdateLicenseProductRequestDto {
  @ApiPropertyOptional({ type: String, maxLength: 128 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  displayName?: string;

  @ApiPropertyOptional({ type: Boolean, description: "Inactive products cannot issue tokens" })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class LicenseProductResponseDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String })
  productKey!: string;

  @ApiProperty({ type: String })
  displayName!: string;

  @ApiProperty({ enum: LICENSE_TOKEN_FORMATS })
  tokenFormat!: string;

  @ApiProperty({ type: Boolean })
  isActive!: boolean;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class ListLicenseProductsRequestDto extends CommonListRequestDto {}

export class ListLicenseProductsResponseDto extends CommonListResponseDto<LicenseProductResponseDto> {
  @ApiProperty({ type: LicenseProductResponseDto, isArray: true })
  declare records: LicenseProductResponseDto[];
}

// --- Licenses ----------------------------------------------------------------

export class CreateLicenseRequestDto {
  @ApiProperty({ type: String, description: "LicenseProduct id the license belongs to" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  productId!: string;

  @ApiPropertyOptional({
    type: String,
    description: "Host user id of the license owner (plain scalar, no foreign key)",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  ownerUserId?: string;

  @ApiProperty({ type: String, description: "Hard expiry as an ISO 8601 date-time" })
  @IsDateString()
  expiresAt!: string;

  @ApiProperty({ type: Number, description: "Offline validity window in hours", example: 72 })
  @IsInt()
  @Min(1)
  @Max(LICENSE_TOKEN_TTL_HOURS_MAX)
  tokenTtlHours!: number;

  @ApiProperty({ type: String, description: "Minimum client version (dotted numeric)", example: "0.1.0" })
  @IsString()
  @Matches(LICENSE_MIN_APP_VERSION_PATTERN)
  minAppVersion!: string;

  @ApiPropertyOptional({
    type: String,
    isArray: true,
    description: "Entitlement flags carried into every token of this license",
    example: ["licensed.run"],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  entitlements?: string[];

  @ApiProperty({ type: Number, description: "Maximum concurrently active seats", example: 1 })
  @IsInt()
  @Min(1)
  maxSeats!: number;
}

export class UpdateLicenseRequestDto {
  @ApiPropertyOptional({ type: String, description: "Hard expiry as an ISO 8601 date-time" })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;

  @ApiPropertyOptional({ type: Number, description: "Offline validity window in hours" })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LICENSE_TOKEN_TTL_HOURS_MAX)
  tokenTtlHours?: number;

  @ApiPropertyOptional({ type: String, description: "Minimum client version (dotted numeric)" })
  @IsOptional()
  @IsString()
  @Matches(LICENSE_MIN_APP_VERSION_PATTERN)
  minAppVersion?: string;

  @ApiPropertyOptional({ type: String, isArray: true, description: "Entitlement flags carried into tokens" })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  entitlements?: string[];

  @ApiPropertyOptional({ type: Number, description: "Maximum concurrently active seats" })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxSeats?: number;
}

export class LicenseResponseDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String, description: "Unguessable public license id used in API paths and tokens" })
  licenseId!: string;

  @ApiProperty({ type: String })
  productId!: string;

  @ApiPropertyOptional({ type: String, nullable: true, description: "Host user id of the license owner" })
  ownerUserId?: string | null;

  @ApiProperty({ type: Date })
  expiresAt!: Date;

  @ApiProperty({ type: Number })
  tokenTtlHours!: number;

  @ApiProperty({ type: String })
  minAppVersion!: string;

  @ApiProperty({ type: String, isArray: true })
  entitlements!: string[];

  @ApiProperty({ type: Number })
  maxSeats!: number;

  @ApiPropertyOptional({ type: Date, nullable: true })
  revokedAt?: Date | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class ListLicensesRequestDto extends CommonListRequestDto {
  @ApiPropertyOptional({ type: String, description: "Filter by LicenseProduct id" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  productId?: string;

  @ApiPropertyOptional({ type: String, description: "Filter by owner user id" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ownerUserId?: string;
}

export class ListLicensesResponseDto extends CommonListResponseDto<LicenseResponseDto> {
  @ApiProperty({ type: LicenseResponseDto, isArray: true })
  declare records: LicenseResponseDto[];
}

// --- Seats -------------------------------------------------------------------

export class BindLicenseSeatRequestDto {
  @ApiProperty({ type: String, description: "Opaque machine fingerprint bound to the seat", maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fingerprint!: string;

  @ApiPropertyOptional({ type: String, description: "Human-readable device label", maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  label?: string;
}

export class LicenseSeatResponseDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String, description: "Unguessable public seat id" })
  seatId!: string;

  @ApiProperty({ type: String, description: "Public license id this seat belongs to" })
  licenseId!: string;

  @ApiProperty({ type: String })
  fingerprint!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  label?: string | null;

  @ApiProperty({ type: Date })
  boundAt!: Date;

  @ApiPropertyOptional({ type: Date, nullable: true })
  revokedAt?: Date | null;

  @ApiPropertyOptional({ type: Date, nullable: true, description: "Last token issuance for this seat" })
  lastTokenIssuedAt?: Date | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class ListLicenseSeatsRequestDto extends CommonListRequestDto {}

export class ListLicenseSeatsResponseDto extends CommonListResponseDto<LicenseSeatResponseDto> {
  @ApiProperty({ type: LicenseSeatResponseDto, isArray: true })
  declare records: LicenseSeatResponseDto[];
}

// --- Tokens ------------------------------------------------------------------

export class IssueLicenseTokenRequestDto {
  @ApiProperty({ type: String, description: "Seat id the token is issued for" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  seatId!: string;

  @ApiPropertyOptional({
    type: String,
    description: "Opaque key-wrap claim carried verbatim into the token; empty or base64url of a 32-byte key",
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  keyWrap?: string;
}

export class IssueSelfLicenseTokenRequestDto {
  @ApiProperty({ type: String, description: "Product key of the license to activate", example: "example-product" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(LICENSE_PRODUCT_KEY_MAX_LENGTH)
  productKey!: string;

  @ApiPropertyOptional({
    type: String,
    description: "Public license id; when omitted the caller's newest active license for the product is used",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  licenseId?: string;

  @ApiProperty({ type: String, description: "Machine fingerprint to bind or reuse a seat for", maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fingerprint!: string;

  @ApiPropertyOptional({ type: String, description: "Device label used when a new seat is bound", maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  label?: string;

  @ApiPropertyOptional({
    type: String,
    description: "Opaque key-wrap claim carried verbatim into the token; empty or base64url of a 32-byte key",
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  keyWrap?: string;
}

export class LicenseTokenResponseDto {
  @ApiProperty({ type: String, description: "Signed license token string" })
  token!: string;

  @ApiProperty({ type: String })
  licenseId!: string;

  @ApiProperty({ type: String })
  seatId!: string;

  @ApiProperty({ type: String })
  fingerprint!: string;

  @ApiProperty({ type: Number, description: "Issuance time in epoch seconds" })
  issuedAt!: number;

  @ApiProperty({ type: Number, description: "Hard expiry in epoch seconds" })
  expiresAt!: number;

  @ApiProperty({ type: Number })
  tokenTtlHours!: number;

  @ApiProperty({ type: String })
  minAppVersion!: string;

  @ApiProperty({ type: String, isArray: true })
  entitlements!: string[];
}
