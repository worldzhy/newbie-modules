import type { AwsCrossAccountBinding } from "@generated/prisma/client";

export function serializeBinding(binding: AwsCrossAccountBinding) {
  return {
    id: binding.id,
    accountId: binding.accountId,
    name: binding.name,
    roleArn: binding.roleArn,
    externalId: binding.externalId,
    pendingExternalId: binding.pendingExternalId,
    roleName: binding.roleName,
    rotationLambdaArn: binding.rotationLambdaArn,
    defaultRegion: binding.defaultRegion,
    regions: binding.regions,
    lastVerifiedAt: binding.lastVerifiedAt,
    updatedAt: binding.updatedAt,
  };
}

export function serializeAccount(
  accountId: string,
  binding: AwsCrossAccountBinding | null,
  defaultAccountId: string | null,
) {
  if (!binding) {
    return { accountId, configured: false, credential: null, defaultAccountId };
  }
  return {
    accountId,
    configured: Boolean(binding.roleArn),
    credential: serializeBinding(binding),
    defaultAccountId,
  };
}

export function serializeConsumer(
  consumerId: string,
  binding: AwsCrossAccountBinding | null,
  defaultAccountId: string | null,
) {
  return {
    consumerId,
    accountId: binding?.accountId ?? null,
    configured: Boolean(binding?.roleArn),
    credential: binding ? serializeBinding(binding) : null,
    defaultAccountId,
  };
}
