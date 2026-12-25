import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import type { NotificationPushFailureDto } from "./notification-center.dto";

// Upper bound for the unresolved push-failure admin listing (R5-P2-07).
const MAX_UNRESOLVED_PUSH_FAILURES = 200;

/**
 * Push failure ledger: records per-recipient failures after pushes, resolves
 * them automatically when the recipient later succeeds, and lists the
 * unresolved ones for the admin view.
 */
export class NotificationPushFailures {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Record a push failure for a recipient. Called by the center itself after
   * system-scope pushes, and exposed for hosts to report project-scope push
   * failures.
   */
  async recordFailure(notificationRecordId: string | null, recipientKey: string, error: string): Promise<void> {
    await this.prisma.notificationPushFailure.create({
      data: {
        notificationRecordId,
        recipientKey,
        error: error.slice(0, 1000),
      },
    });
  }

  /**
   * Auto-resolve all historical failures for a recipient when it later succeeds.
   */
  async resolveFailures(recipientKey: string): Promise<void> {
    await this.prisma.notificationPushFailure.updateMany({
      where: { recipientKey, resolvedAt: null },
      data: { resolvedAt: new Date() },
    });
  }

  /**
   * List unresolved push failures with linked notification title when available.
   */
  async listUnresolved(): Promise<NotificationPushFailureDto[]> {
    const failures = await this.prisma.notificationPushFailure.findMany({
      where: { resolvedAt: null },
      orderBy: { createdAt: "desc" },
      // Unresolved failures accumulate forever when a recipient stays broken;
      // this admin view is bounded so the response cannot grow without limit
      // (R5-P2-07).
      take: MAX_UNRESOLVED_PUSH_FAILURES,
      include: { notificationRecord: { select: { title: true } } },
    });
    return failures.map((failure) => ({
      id: failure.id,
      notificationRecordId: failure.notificationRecordId,
      notificationTitle: failure.notificationRecord?.title ?? null,
      recipientKey: failure.recipientKey,
      error: failure.error,
      createdAt: failure.createdAt,
      resolvedAt: failure.resolvedAt,
    }));
  }
}
