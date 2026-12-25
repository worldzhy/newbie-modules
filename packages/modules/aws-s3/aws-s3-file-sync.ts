import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { AwsS3Service } from "./aws-s3.service";
import { findParentFolderId } from "./aws-s3-file-path";

/** Objects per S3 listing page and database batch during a full-bucket sync. */
const SYNC_PAGE_SIZE = 500;

/** Mirrors the S3 bucket into the s3File table, one cursor page at a time. */
export class AwsS3FileSync {
  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: AwsS3Service,
    private readonly bucket: string,
  ) {}

  async sync() {
    // [step 1] Check if the s3File table is empty.
    const count = await this.prisma.s3File.count();
    if (count > 0) {
      throw new Error("The s3File table is not empty. Please clear the table before syncing.");
    }

    // [step 2] Mirror the bucket page by page. Materialising every object in
    // one array would make memory grow with bucket size, so each S3 cursor
    // page is written and linked before the next page is listed.
    const fileIdByKey = new Map<string, string>();
    let nextToken: string | undefined;

    do {
      const page = await this.s3.listObjectsByCursor({ pageSize: SYNC_PAGE_SIZE, nextToken });
      nextToken = page.nextToken ?? undefined;

      if (page.records.length === 0) {
        continue;
      }

      // [step 3] Create records for this page.
      const files = await this.prisma.s3File.createManyAndReturn({
        data: page.records.map(({ s3Key, size }) => {
          const isFolder = s3Key.endsWith("/");
          const name = isFolder ? s3Key.slice(0, -1).split("/").pop() || "" : s3Key.split("/").pop() || "";
          const type = isFolder ? "folder" : s3Key.split(".").pop() || "";
          return { name, type, size, s3Bucket: this.bucket, s3Key };
        }),
        select: { id: true, s3Key: true },
      });

      for (const { id, s3Key } of files) {
        fileIdByKey.set(s3Key, id);
      }

      // [step 4] Link parent-child relationships one parent at a time. S3
      // lists keys lexicographically, so a folder key always precedes its
      // children and every parent is already present in fileIdByKey.
      const childIdsByParentId = new Map<string, string[]>();
      for (const { id, s3Key } of files) {
        const parentId = findParentFolderId(s3Key, fileIdByKey);
        if (!parentId) {
          continue;
        }
        const childIds = childIdsByParentId.get(parentId) ?? [];
        childIds.push(id);
        childIdsByParentId.set(parentId, childIds);
      }

      for (const [parentId, childIds] of childIdsByParentId) {
        await this.prisma.s3File.updateMany({ where: { id: { in: childIds } }, data: { parentId } });
      }
    } while (nextToken);
  }
}
