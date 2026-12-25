import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { generateRandomString } from "@devbie/newbie/utilities/random.util";
import { S3File } from "@generated/prisma/client";
import { extname } from "path";
import { AwsS3Service } from "./aws-s3.service";
import { S3FilePathResolver } from "./aws-s3-file-path";

/** Moves, copies and recursive deletes for the s3File tree. */
export class AwsS3FileCopy {
  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: AwsS3Service,
    private readonly bucket: string,
    private readonly paths: S3FilePathResolver,
  ) {}

  async moveFileOrFolder(params: {
    fileId: string; // The file or folder ID to be moved.
    destinationParentId?: string; // The destination folder ID, if not provided, the file will be moved to the root directory.
  }) {
    // [step 1] Get the file or folder to be moved.
    const originalFile = await this.prisma.s3File.findFirstOrThrow({
      where: { id: params.fileId },
    });

    // [step 2] Copy the file or folder.
    if (originalFile.type === "folder") {
      await this.copyFolder({
        folder: originalFile,
        destinationParentId: params.destinationParentId,
      });
    } else {
      await this.copySingleFile({
        file: originalFile,
        destinationParentId: params.destinationParentId,
      });
    }

    // [step 3] Delete the original folder in S3 recursively.
    await this.s3.deleteObjectRecursively({
      bucket: originalFile.s3Bucket,
      key: originalFile.s3Key,
    });

    // [step 4] Delete the original folder record in the database recursively.
    await this.deleteFileRecursively(originalFile.id);
  }

  // Delete a file in AWS S3, then delete the record in the database.
  async deleteFile(fileId: string) {
    const file = await this.prisma.s3File.findFirstOrThrow({
      where: { id: fileId },
    });

    await this.s3.deleteObjectRecursively({
      bucket: file.s3Bucket,
      key: file.s3Key,
    });
    await this.deleteFileRecursively(fileId);
  }

  private async deleteFileRecursively(fileId: string) {
    // [step 1] Delete file.
    await this.prisma.s3File.delete({ where: { id: fileId } });

    // [step 2] Delete files in the folder.
    const filesInFolder = await this.prisma.s3File.findMany({
      where: { parentId: fileId },
      select: { id: true },
    });

    for (let i = 0; i < filesInFolder.length; i++) {
      await this.deleteFileRecursively(filesInFolder[i].id);
    }
  }

  private async copySingleFile(params: {
    file: S3File; // The file to be moved.
    destinationParentId?: string; // The destination folder ID, if not provided, the file will be moved to the root directory.
  }) {
    // [step 1] Get the file.
    const file = params.file;
    const destinationParentId = params.destinationParentId || null;

    // [step 2] Check if a file with the same name exists in the destination folder.
    const existingFile = await this.prisma.s3File.findFirst({
      where: {
        name: file.name,
        s3Bucket: this.bucket,
        parentId: destinationParentId,
      },
      select: { id: true, s3Key: true },
    });

    // [step 3]  Generate destination s3Key and name based on whether the file exists and the overwrite option.
    if (existingFile) {
      const ext = extname(file.name);
      const randomStr = await generateRandomString(6);
      if (ext === "") {
        file.name += randomStr;
      } else {
        file.name = file.name.slice(0, -ext.length) + randomStr + ext;
      }
    }

    let destinationS3Key: string;
    if (destinationParentId) {
      destinationS3Key = (await this.paths.getFilePathString(destinationParentId)) + `/${file.name}`;
    } else {
      destinationS3Key = file.name;
    }
    if (file.type === "folder") {
      destinationS3Key += "/";
    }

    // [step 4] Copy the object in S3 and create a new record in the database.
    const s3CopyResponse = await this.s3.copyObject({
      bucket: this.bucket,
      sourceKey: encodeURIComponent(file.s3Key), // [issue] https://github.com/aws/aws-sdk-js-v3/issues/6596
      destinationKey: destinationS3Key,
    });

    return await this.prisma.s3File.create({
      data: {
        name: file.name,
        type: file.type,
        size: file.size,
        s3Bucket: file.s3Bucket,
        s3Key: destinationS3Key,
        s3Response: s3CopyResponse as object,
        parentId: destinationParentId,
      },
      select: { id: true, name: true },
    });
  }

  private async copyFolder(params: {
    folder: S3File; // The folder to be moved.
    destinationParentId?: string; // The destination folder ID, if not provided, the file will be moved to the root directory.
  }) {
    // [step 1] Copy the folder.
    const newFolder = await this.copySingleFile({
      file: params.folder,
      destinationParentId: params.destinationParentId,
    });

    // [step 2] Copy files in the folder.
    const filesInFolder = await this.prisma.s3File.findMany({
      where: { parentId: params.folder.id },
    });

    for (let i = 0; i < filesInFolder.length; i++) {
      const file = filesInFolder[i];

      if (file.type === "folder") {
        await this.copyFolder({
          folder: file,
          destinationParentId: newFolder.id,
        });
      } else {
        await this.copySingleFile({
          file: file,
          destinationParentId: newFolder.id,
        });
      }
    }
  }
}
