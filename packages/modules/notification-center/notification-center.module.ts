import { Global, Module } from "@nestjs/common";
import { NotificationCenterController } from "./notification-center.controller";
import { NotificationCenterService } from "./notification-center.service";
import { NotificationDeliveryRuleService } from "./notification-center-delivery-rule.service";
import { NotificationRegistryService } from "./notification-center-registry.service";
import { NotificationSettingService } from "./notification-center-setting.service";

@Global()
@Module({
  controllers: [NotificationCenterController],
  providers: [
    NotificationCenterService,
    NotificationDeliveryRuleService,
    NotificationRegistryService,
    NotificationSettingService,
  ],
  exports: [
    NotificationCenterService,
    NotificationDeliveryRuleService,
    NotificationRegistryService,
    NotificationSettingService,
  ],
})
export class NotificationCenterModule {}
