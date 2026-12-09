import { PrismaService } from "@devbie/newbie/prisma/prisma.service";

export interface InstallationLivenessTouchOptions {
  /** Reuse one timestamp when the caller also writes installation facts. */
  now?: Date;
  /** Ping-only reporters leave firstSeenAt unchanged until a full report. */
  initializeFirstSeen?: boolean;
}

/**
 * Advance the shared Installation liveness timestamps without a read first.
 * All collectors use this writer so firstSeenAt remains a write-once value.
 */
export async function touchInstallationLiveness(
  prisma: PrismaService,
  installationId: string,
  options: InstallationLivenessTouchOptions = {},
): Promise<void> {
  const now = options.now ?? new Date();
  if (options.initializeFirstSeen === false) {
    await prisma.$executeRaw`
      UPDATE "module/security"."Installation"
      SET "lastSeenAt" = ${now}, "updatedAt" = ${now}
      WHERE "id" = ${installationId}
    `;
    return;
  }
  await prisma.$executeRaw`
    UPDATE "module/security"."Installation"
    SET "firstSeenAt" = COALESCE("firstSeenAt", ${now}),
        "lastSeenAt" = ${now},
        "updatedAt" = ${now}
    WHERE "id" = ${installationId}
  `;
}
