import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";
import { AuditAction, AuditActorType, AuditEvent, AuditLogService } from "@modules/audit/audit-log.service";
import {
  CENTER_SETTING_SINGLETON_ID,
  DEFAULT_PUSH_ENABLED,
  PG_UNIQUE_VIOLATION,
} from "./notification-center.constants";
import {
  NotificationCenterSettingDto,
  TestPushResultDto,
  UpdateNotificationCenterSettingDto,
} from "./notification-center.dto";
import { NotificationPushFailures } from "./notification-center-push-failures";
import type { NotificationPushPort, PushDeliveryResult } from "./notification-center-push.types";

/**
 * Center-level push switch and the host push port diagnostics: the singleton
 * setting row (created lazily, read without writing on preview paths), its
 * audited updates and the test-push probe.
 */
export class NotificationCenterMasterSwitch {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pushFailures: NotificationPushFailures,
    private readonly pushPort?: NotificationPushPort,
    private readonly auditLogService?: AuditLogService,
  ) {}

  async getCenterSettings(): Promise<NotificationCenterSettingDto> {
    const setting = await this.getOrCreateCenterSetting();
    return { isPushEnabled: setting.isPushEnabled };
  }

  async updateCenterSettings(
    body: UpdateNotificationCenterSettingDto,
    actorId?: string,
  ): Promise<NotificationCenterSettingDto> {
    const setting = await this.getOrCreateCenterSetting();

    const updated = await this.prisma.notificationCenterSetting.update({
      where: { id: setting.id },
      data: {
        ...(body.isPushEnabled !== undefined ? { isPushEnabled: body.isPushEnabled } : {}),
      },
    });

    // The master switch decides whether any push leaves the platform, so the
    // audit row carries both sides of the flip (ADR-084).
    void this.auditLogService?.record(AuditEvent.NOTIFICATION_CENTER_SETTING_UPDATED, {
      actorType: actorId ? AuditActorType.USER : AuditActorType.SYSTEM,
      actorId: actorId ?? null,
      action: AuditAction.UPDATE,
      resourceType: Prisma.ModelName.NotificationCenterSetting,
      resourceId: String(updated.id),
      detail: { isPushEnabled: updated.isPushEnabled, previousIsPushEnabled: setting.isPushEnabled },
    });

    return { isPushEnabled: updated.isPushEnabled };
  }

  async testPush(): Promise<TestPushResultDto> {
    const setting = await this.getOrCreateCenterSetting();
    if (!setting.isPushEnabled) {
      throw new BadRequestException("Push is disabled.");
    }
    if (!this.pushPort) {
      throw new BadRequestException("No push adapter is configured by the host application.");
    }
    let results: PushDeliveryResult[];
    try {
      results = await this.pushPort.pushSystemText("Notification center test: push delivery is working.");
    } catch (error) {
      // Adapter-level failure (DB down enumerating bindings, chat client crash, etc.).
      // Surface it as a single synthetic failure so the diagnostic toast shows
      // something actionable instead of a generic 500. Do NOT persist this row —
      // testPush is a diagnostic tool and its results must not mix with real delivery records.
      const message = getErrorMessage(error);
      return {
        succeeded: 0,
        failed: 1,
        results: [
          {
            recipientKey: "__adapter__",
            success: false,
            error: `Push adapter failed: ${message}`,
          },
        ],
      };
    }
    // Self-heal unresolved failures for any recipient that succeeded in this test.
    // testPush is the user's "I just fixed it — verify" tool, so its successes
    // should wipe stale red-badge rows. Failures are NOT recorded (ephemeral).
    const successfulKeys = results.filter((r) => r.success).map((r) => r.recipientKey);
    await Promise.all(successfulKeys.map((key) => this.pushFailures.resolveFailures(key)));
    return {
      succeeded: results.filter((result) => result.success).length,
      failed: results.filter((result) => !result.success).length,
      results,
    };
  }

  /**
   * Read-only counterpart of `getOrCreateCenterSetting` for preview paths
   * (R39-12). A dry run must not write: an operator asking "what would happen"
   * should not materialise the singleton row as a side effect. A missing row
   * means the center switch was never turned on, which is the same default the
   * creating path would persist.
   */
  async readCenterSetting(): Promise<{ isPushEnabled: boolean }> {
    const row = await this.prisma.notificationCenterSetting.findUnique({
      where: { id: CENTER_SETTING_SINGLETON_ID },
    });
    return { isPushEnabled: row?.isPushEnabled ?? DEFAULT_PUSH_ENABLED };
  }

  async getOrCreateCenterSetting() {
    const existing = await this.prisma.notificationCenterSetting.findUnique({
      where: { id: CENTER_SETTING_SINGLETON_ID },
    });
    if (existing) {
      return existing;
    }
    try {
      return await this.prisma.notificationCenterSetting.create({
        data: {
          id: CENTER_SETTING_SINGLETON_ID,
          isPushEnabled: DEFAULT_PUSH_ENABLED,
        },
      });
    } catch (error) {
      // Two deliveries can race on the first read of the singleton row. The
      // winner's row is the answer; anything else is a real failure (R39-10).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === PG_UNIQUE_VIOLATION) {
        const raced = await this.prisma.notificationCenterSetting.findUnique({
          where: { id: CENTER_SETTING_SINGLETON_ID },
        });
        if (raced) {
          return raced;
        }
      }
      throw error;
    }
  }
}
