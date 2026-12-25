import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { DescribeSecretResponse, SecretListEntry } from "@aws-sdk/client-secrets-manager";
import { MANAGED_TAG_KEY, SECRET_TYPE_TAG_KEY, SECRET_TYPES, SecretType } from "./aws-secrets-manager.types";

/** Reject entries that do not carry the `devbie:managed` ownership tag. */
export function assertManaged(entry: DescribeSecretResponse): void {
  const managed = entry.Tags?.some((tag) => tag.Key === MANAGED_TAG_KEY && tag.Value === "true") ?? false;
  if (!managed) {
    throw new NotFoundException("Secret not found in AWS Secrets Manager");
  }
}

export function isAwsNotFound(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { name?: string }).name === "ResourceNotFoundException"
  );
}

/**
 * Map AWS SDK errors onto HTTP semantics. Logs only the non-sensitive error
 * name, HTTP status and AWS requestId — raw SDK messages can contain ARNs
 * and account IDs and must never reach the log sink.
 */
export function toHttpException(error: unknown, logger: Logger): HttpException {
  const { name, $metadata } = (error ?? {}) as {
    name?: string;
    $metadata?: { httpStatusCode?: number; requestId?: string };
  };
  logger.warn(
    `AWS Secrets Manager call failed: name=${name ?? "UnknownError"} ` +
      `status=${$metadata?.httpStatusCode ?? "n/a"} requestId=${$metadata?.requestId ?? "n/a"}`,
  );
  switch (name) {
    case "ResourceNotFoundException":
      return new NotFoundException("Secret not found in AWS Secrets Manager");
    case "ResourceExistsException":
      return new ConflictException("A secret with this name already exists in AWS Secrets Manager");
    case "InvalidParameterException":
    case "InvalidRequestException":
    case "ValidationException":
      return new BadRequestException("Invalid request for AWS Secrets Manager");
    case "TimeoutError":
    case "NetworkingError":
    case "ETIMEDOUT":
    case "ECONNRESET":
    case "EPIPE":
      return new ServiceUnavailableException("AWS Secrets Manager is temporarily unavailable");
    default:
      return new BadGatewayException("AWS Secrets Manager request failed");
  }
}

export async function callAws<T>(operation: () => Promise<T>, logger: Logger): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw toHttpException(error, logger);
  }
}

export function toSecretResponse(entry: SecretListEntry, region: string) {
  const type = entry.Tags?.find((tag) => tag.Key === SECRET_TYPE_TAG_KEY)?.Value ?? null;
  return {
    name: entry.Name!,
    arn: entry.ARN!,
    description: entry.Description ?? null,
    type: type && (SECRET_TYPES as readonly string[]).includes(type) ? (type as SecretType) : null,
    region,
    isRotationEnabled: entry.RotationEnabled ?? false,
    rotationLambdaArn: entry.RotationLambdaARN ?? null,
    rotationRules: entry.RotationRules ?? null,
    lastRotatedAt: entry.LastRotatedDate ?? null,
    lastChangedAt: entry.LastChangedDate ?? null,
    createdAt: entry.CreatedDate ?? null,
  };
}
