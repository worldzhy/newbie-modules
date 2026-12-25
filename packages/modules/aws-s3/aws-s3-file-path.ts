import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { generateUuid } from "@devbie/newbie/utilities/random.util";
import { extname } from "path";

/** Resolve a key's parent folder id, seeing only rows written by this sync. */
export function findParentFolderId(s3Key: string, fileIdByKey: Map<string, string>): string | undefined {
  const parts = (s3Key.endsWith("/") ? s3Key.slice(0, -1) : s3Key).split("/");
  if (parts.length <= 1) {
    return undefined;
  }
  return fileIdByKey.get(parts.slice(0, -1).join("/") + "/");
}

/** Folder-chain resolution and generated object keys for the s3File table. */
export class S3FilePathResolver {
  constructor(private readonly prisma: PrismaService) {}

  // Get the file path.
  async getFilePath(fileId: string) {
    const path: object[] = [];

    // [step 1] Get current file.
    const file = await this.prisma.s3File.findFirstOrThrow({
      where: { id: fileId },
      select: { id: true, name: true, type: true, parentId: true },
    });
    path.push(file);

    // [step 2] Get parent file.
    if (file.parentId) {
      path.push(...(await this.getFilePath(file.parentId)));
    }

    return path;
  }

  async getFilePathString(fileId: string) {
    let path = "";

    // [step 1] Get current file.
    const file = await this.prisma.s3File.findFirstOrThrow({
      where: { id: fileId },
      select: { id: true, name: true, type: true, parentId: true },
    });
    path = file.name;

    // [step 2] Get parent file.
    if (file.parentId) {
      path = (await this.getFilePathString(file.parentId)) + "/" + path;
    }

    return path;
  }

  async generateS3Key(params: { name: string; parentId?: string; path?: string }) {
    let s3Key: string;

    if (params.parentId) {
      s3Key = (await this.getFilePathString(params.parentId)) + `/${generateUuid()}${extname(params.name)}`;
    } else if (params.path) {
      s3Key = `${params.path}/${generateUuid()}${extname(params.name)}`;
    } else {
      s3Key = `${generateUuid()}${extname(params.name)}`;
    }

    return s3Key;
  }
}
