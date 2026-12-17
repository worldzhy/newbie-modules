import { Global, Module } from "@nestjs/common";
import { TwoFactorModule } from "@modules/account/modules/two-factor/two-factor.module";

import { LoginByApprovedSubnetController } from "./login-by-approved-subnet.controller";
import { LoginByGoogleController } from "./login-by-google.controller";
import { LoginByLarkController } from "./login-by-lark.controller";
import { LoginByNightwatchController } from "./login-by-nightwatch.controller";
import { LoginByPasswordController } from "./login-by-password.controller";
import { LoginByTotpController } from "./login-by-totp.controller";
import { LoginByVerificationCodeController } from "./login-by-verificationcode.controller";
import { LogoutController } from "./logout.controller";
import { RefreshSessionController } from "./refresh-session.controller";
import { SignupEmailVerifyController } from "./signup-email-verify.controller";
import { SignupController } from "./signup.controller";
import { WechatAuthController } from "./wechat/auth.controller";

import { AuthService } from "./auth.service";
import { WechatAuthService } from "./wechat/auth.service";
import { LarkAuthService } from "./lark/lark-auth.service";
import { NightwatchAuthService } from "./nightwatch/nightwatch-auth.service";

// Login-flow passport strategies. They live in account (not in the security
// foundation module) because they orchestrate account data: users, sessions,
// verification codes. They register globally with passport by being providers.
import { PasswordStrategy } from "./strategies/password.strategy";
import { VerificationCodeStrategy } from "./strategies/verification-code.strategy";
import { RefreshTokenStrategy } from "./strategies/refresh-token.strategy";
import { GoogleStrategy } from "./strategies/google.strategy";

@Global()
@Module({
  imports: [TwoFactorModule],
  controllers: [
    LoginByApprovedSubnetController,
    LoginByGoogleController,
    LoginByLarkController,
    LoginByNightwatchController,
    LoginByPasswordController,
    LoginByTotpController,
    LoginByVerificationCodeController,
    LogoutController,
    RefreshSessionController,
    SignupEmailVerifyController,
    SignupController,
    WechatAuthController,
  ],
  providers: [
    AuthService,
    WechatAuthService,
    LarkAuthService,
    NightwatchAuthService,
    PasswordStrategy,
    VerificationCodeStrategy,
    RefreshTokenStrategy,
    GoogleStrategy,
  ],
  exports: [AuthService, WechatAuthService, LarkAuthService, NightwatchAuthService],
})
export class AuthModule {}
