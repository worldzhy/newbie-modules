import { BadRequestException, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import type { License, LicenseProduct, LicenseDevice } from "@generated/prisma/client";
import { LICENSE_SIGNING_KEY_ENCRYPTION_CONFIG_PATH } from "./license.constants";
import { decryptLicenseSigningPrivateKey, parseLicenseSigningKeyEncryptionKey } from "./license-signing-key-cipher";
import { resolveLicenseTokenCodec, UnsupportedLicenseTokenFormatError } from "./license-token-codec";
import { buildLicenseTokenClaims, type LicenseTokenClaims } from "./license-token-claims";
import { licenseTokenClaimsProblems } from "./license-validators";

export interface SignedLicenseToken {
  token: string;
  claims: LicenseTokenClaims;
}

/**
 * Signs license tokens for one device (ADR-103 D3).
 *
 * The signing key, codec and payload are all derived from
 * `LicenseDevice -> License -> LicenseProduct`: callers never pick a key or a
 * codec. Missing, malformed or undecryptable key material fails closed with a
 * 503, and neither the private key nor the signed token ever enters a log.
 */
@Injectable()
export class LicenseTokenSigner {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Fails closed with 503 when the product cannot sign right now. Self-service
   * provisioning calls this before creating or extending a license so missing
   * or undecryptable key material never leaves a mutated license behind.
   */
  async assertProductCanSign(product: LicenseProduct): Promise<void> {
    const signingKey = await this.prisma.licenseSigningKey.findFirst({
      where: { productId: product.id, status: "ACTIVE" },
    });
    if (!signingKey) {
      throw new ServiceUnavailableException(`License product '${product.productKey}' has no active signing key.`);
    }
    this.decryptPrivateKey(signingKey.privateKeyCipher);
    try {
      resolveLicenseTokenCodec(product.tokenFormat);
    } catch (error) {
      if (error instanceof UnsupportedLicenseTokenFormatError) {
        throw new ServiceUnavailableException(error.message);
      }
      throw error;
    }
  }

  async signForDevice(params: {
    product: LicenseProduct;
    license: License;
    device: LicenseDevice;
    keyWrap: string;
    issuedAtSeconds: number;
  }): Promise<SignedLicenseToken> {
    const signingKey = await this.prisma.licenseSigningKey.findFirst({
      where: { productId: params.product.id, status: "ACTIVE" },
    });
    if (!signingKey) {
      throw new ServiceUnavailableException(
        `License product '${params.product.productKey}' has no active signing key.`,
      );
    }

    const privateKeyDer = this.decryptPrivateKey(signingKey.privateKeyCipher);
    const claims = buildLicenseTokenClaims({
      license: params.license,
      device: params.device,
      keyWrap: params.keyWrap,
      issuedAtSeconds: params.issuedAtSeconds,
    });
    const problems = licenseTokenClaimsProblems(claims);
    if (problems.length > 0) {
      throw new BadRequestException(`Refusing to sign an invalid license token: ${problems.join("; ")}`);
    }

    let token: string;
    try {
      const codec = resolveLicenseTokenCodec(params.product.tokenFormat);
      token = codec.sign(claims, privateKeyDer);
    } catch (error) {
      if (error instanceof UnsupportedLicenseTokenFormatError) {
        throw new ServiceUnavailableException(error.message);
      }
      throw new ServiceUnavailableException("The stored license signing key cannot sign tokens.");
    }
    return { token, claims };
  }

  private decryptPrivateKey(cipherText: string): Buffer {
    try {
      const masterKey = parseLicenseSigningKeyEncryptionKey(
        this.config.get<string>(LICENSE_SIGNING_KEY_ENCRYPTION_CONFIG_PATH),
      );
      return decryptLicenseSigningPrivateKey(cipherText, masterKey);
    } catch (error) {
      throw new ServiceUnavailableException(
        error instanceof Error ? error.message : "The license signing key cannot be decrypted.",
      );
    }
  }
}
