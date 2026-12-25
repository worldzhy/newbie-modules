import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import {
  ListNotificationsRequestDto,
  ListNotificationsResponseDto,
  MarkAllNotificationsReadResponseDto,
  MarkNotificationReadResponseDto,
  NotificationDeliveryAttemptDto,
  NotificationRecordDto,
  UnreadCountResponseDto,
} from "./notification-center.dto";

// Page size for the "mark all read" scan: receipts are written page by page, so
// memory stays flat regardless of the unread count (R44-08).
const MARK_ALL_READ_BATCH_SIZE = 500;

/**
 * Read side of the notification center: record listing, unread counts, read
 * receipts and delivery-attempt lookups, all scoped by the caller's visible
 * projects and account creation time.
 */
export class NotificationRecordQuery {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    userId: string,
    visibleProjectIds: string[],
    query: ListNotificationsRequestDto,
  ): Promise<ListNotificationsResponseDto> {
    const visibleSince = await this.getVisibilityFloor(userId);
    const projectVisibility = this.buildProjectVisibilityWhere(visibleProjectIds);
    const unreadOnly = query.unreadOnly === "true";
    const notificationKeys = query.notificationKeys
      ?.split(",")
      .map((key) => key.trim())
      .filter(Boolean);

    const result = await this.prisma.findManyInManyPages({
      model: Prisma.ModelName.NotificationRecord,
      pagination: { page: query.page, pageSize: query.pageSize },
      findManyArgs: {
        where: {
          createdAt: { gte: visibleSince },
          ...projectVisibility,
          ...(unreadOnly ? { receipts: { none: { userId } } } : {}),
          ...(query.severity ? { severity: query.severity } : {}),
          ...(notificationKeys && notificationKeys.length > 0 ? { notificationKey: { in: notificationKeys } } : {}),
          ...(query.projectId ? { projectId: query.projectId } : {}),
        },
        orderBy: { createdAt: "desc" },
      },
    });

    const readIds = await this.getReadIds(
      userId,
      result.records.map((record: NotificationRecordDto) => record.id),
    );
    result.records = result.records.map((record: NotificationRecordDto) => ({
      ...record,
      read: readIds.has(record.id),
    }));
    return result as unknown as ListNotificationsResponseDto;
  }

  async unreadCount(userId: string, visibleProjectIds: string[]): Promise<UnreadCountResponseDto> {
    const visibleSince = await this.getVisibilityFloor(userId);
    const count = await this.prisma.notificationRecord.count({
      where: {
        createdAt: { gte: visibleSince },
        ...this.buildProjectVisibilityWhere(visibleProjectIds),
        receipts: { none: { userId } },
      },
    });
    return { count };
  }

  async markRead(userId: string, id: string, visibleProjectIds: string[]): Promise<MarkNotificationReadResponseDto> {
    // Scope the lookup exactly like list/unreadCount: a record outside the
    // caller's visible projects, or older than the user account, must read as
    // not-found rather than be marked read (R49-06).
    const visibleSince = await this.getVisibilityFloor(userId);
    const record = await this.prisma.notificationRecord.findFirst({
      where: { id, createdAt: { gte: visibleSince }, ...this.buildProjectVisibilityWhere(visibleProjectIds) },
    });
    if (!record) {
      throw new NotFoundException(`Notification not found: ${id}`);
    }
    await this.prisma.notificationReceipt.upsert({
      where: { userId_notificationId: { userId, notificationId: id } },
      create: { userId, notificationId: id },
      update: {},
    });
    return { read: true };
  }

  /**
   * Mark every unread record the caller can see. The scan is paginated: the
   * earlier single-shot read materialised every unread id before writing, which
   * grew unbounded with the record table. Each page writes its receipts before
   * the next read, so `receipts: none` stops matching them and the loop
   * converges.
   */
  async markAllRead(userId: string, visibleProjectIds: string[]): Promise<MarkAllNotificationsReadResponseDto> {
    const visibleSince = await this.getVisibilityFloor(userId);
    const where = {
      createdAt: { gte: visibleSince },
      ...this.buildProjectVisibilityWhere(visibleProjectIds),
      receipts: { none: { userId } },
    };
    let marked = 0;
    for (;;) {
      const batch = await this.prisma.notificationRecord.findMany({
        where,
        select: { id: true },
        take: MARK_ALL_READ_BATCH_SIZE,
      });
      if (batch.length === 0) {
        break;
      }
      await this.prisma.notificationReceipt.createMany({
        data: batch.map((record) => ({ userId, notificationId: record.id })),
        skipDuplicates: true,
      });
      marked += batch.length;
      if (batch.length < MARK_ALL_READ_BATCH_SIZE) {
        break;
      }
    }
    return { marked };
  }

  /**
   * The recorded delivery decision of one notification record (ADR-062). The
   * record list stays lean; the detail panel expands this on demand.
   */
  async getDeliveryAttempt(
    userId: string,
    id: string,
    visibleProjectIds: string[],
  ): Promise<NotificationDeliveryAttemptDto | null> {
    const visibleSince = await this.getVisibilityFloor(userId);
    const record = await this.prisma.notificationRecord.findFirst({
      where: { id, createdAt: { gte: visibleSince }, ...this.buildProjectVisibilityWhere(visibleProjectIds) },
      select: { id: true },
    });
    if (!record) {
      throw new NotFoundException(`Notification not found: ${id}`);
    }
    const attempt = await this.prisma.notificationDeliveryAttempt.findFirst({
      where: { recordId: id },
      orderBy: { createdAt: "desc" },
      select: { decision: true, reason: true, ruleId: true, runtimeReason: true, createdAt: true },
    });
    return attempt ?? null;
  }

  /**
   * Project-scoped rows are visible only to members of that project. System
   * rows (projectId = null) stay platform-wide. The caller's scope is resolved
   * by the controller and passed in; an empty scope keeps only system rows.
   */
  private buildProjectVisibilityWhere(visible: string[]): Prisma.NotificationRecordWhereInput {
    return { OR: [{ projectId: null }, { projectId: { in: visible } }] };
  }

  // Reject a client-supplied projectId that the caller cannot see.
  assertProjectVisible(visible: string[], projectId: string): void {
    if (visible.includes(projectId)) return;
    throw new ForbiddenException(`Project not visible to the caller: ${projectId}`);
  }

  // Notifications created before the user account existed stay invisible,
  // otherwise newly created users would inherit the whole backlog as unread.
  // A missing user row fails closed: an unresolvable account sees nothing
  // instead of falling back to the whole history (R49-06).
  private async getVisibilityFloor(userId: string): Promise<Date> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true } });
    return user?.createdAt ?? new Date();
  }

  private async getReadIds(userId: string, notificationIds: string[]): Promise<Set<string>> {
    if (notificationIds.length === 0) {
      return new Set();
    }
    const receipts = await this.prisma.notificationReceipt.findMany({
      where: { userId, notificationId: { in: notificationIds } },
      select: { notificationId: true },
    });
    return new Set(receipts.map((receipt) => receipt.notificationId));
  }
}
