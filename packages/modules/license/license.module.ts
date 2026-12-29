import { Global, Module } from "@nestjs/common";
import { LicenseController } from "./license.controller";
import { LicenseService } from "./license.service";
import { LicenseTokenSigner } from "./license-token-signer";

/**
 * License capability module (ADR-103): products, licenses, devices and signed
 * offline-verifiable tokens. Depends on `security` (permission decorators) and
 * `audit` (audit log sink), both provided globally by their own modules.
 */
@Global()
@Module({
  controllers: [LicenseController],
  providers: [LicenseService, LicenseTokenSigner],
  exports: [LicenseService],
})
export class LicenseModule {}
