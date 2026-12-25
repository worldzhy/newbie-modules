import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import type { AwsCrossAccountBinding } from "@generated/prisma/client";
import { UpsertAwsCrossAccountBindingDto, UpdateAwsCrossAccountBindingNameDto } from "./aws-cross-account-bindings.dto";
import { AwsCallerIdentity, getCallerIdentity } from "./aws-sts.helper";
import { AwsBindingSessions, DEFAULT_REGION } from "./aws-binding-sessions";

/**
 * Persistence and two-phase identity operations for cross-account bindings:
 * bootstrap drafts, atomic role replacement, rebind drafts, verification,
 * external-ID rotation and deletion. STS probing goes through
 * {@link AwsBindingSessions} so the session cache stays one source.
 */
export class AwsBindingRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: AwsBindingSessions,
  ) {}

  async getByAccountId(accountId: string): Promise<AwsCrossAccountBinding | null> {
    return this.prisma.awsCrossAccountBinding.findUnique({ where: { accountId } });
  }

  async getByConsumerId(consumerId: string): Promise<AwsCrossAccountBinding | null> {
    const usage = await this.prisma.awsCrossAccountBindingUsage.findUnique({
      where: { consumerId },
      include: { binding: true },
    });
    return usage?.binding ?? null;
  }

  /**
   * Create the binding row with just a generated external ID so customers
   * can paste it into the role trust policy before saving the role ARN.
   * Idempotent: an existing row (bootstrapped or fully configured) wins.
   */
  async bootstrap(accountId: string): Promise<AwsCrossAccountBinding> {
    const existing = await this.getByAccountId(accountId);
    if (existing) {
      return existing;
    }
    return this.prisma.awsCrossAccountBinding.create({
      data: {
        accountId,
        externalId: randomUUID(),
        regions: [],
      },
    });
  }

  /**
   * Rename an account. The display name is platform-side metadata, not part of
   * the identity exchange or the usage scope, so this path never probes STS and
   * works for accounts whose role has not been configured yet.
   */
  async rename(accountId: string, dto: UpdateAwsCrossAccountBindingNameDto): Promise<AwsCrossAccountBinding> {
    const existing = await this.getByAccountId(accountId);
    if (!existing) {
      throw new NotFoundException("AWS cross-account binding is not bootstrapped");
    }
    return this.prisma.awsCrossAccountBinding.update({
      where: { id: existing.id },
      data: { name: dto.name?.trim() || null },
    });
  }

  /**
   * Save the binding. Changing the identity is an atomic replacement, not a
   * field edit:
   *
   * - no active identity (roleArn null) => this is first access; the
   *   bootstrap external ID is the draft the role trust policy already uses.
   * - roleArn unchanged => only the usage scope changes: no probe, no
   *   rotation, and any open rebind draft is abandoned.
   * - roleArn differs => a rebind draft must exist (POST :accountId/rebind);
   *   the candidate is probed with the pending external ID and only a
   *   successful probe replaces the whole identity value object.
   *
   * The old external ID always retires with the old role, which is what
   * revokes the previous trust policy: it is no longer matched by any
   * request the platform makes.
   */
  async update(accountId: string, dto: UpsertAwsCrossAccountBindingDto): Promise<AwsCrossAccountBinding> {
    const existing = await this.getByAccountId(accountId);

    const roleArn = dto.roleArn.trim();
    // Regions are usage scope, not identity: an explicit list wins, an omitted
    // list keeps what is stored, and a new binding starts from the default
    // region. An explicitly empty list never reaches here (the DTO rejects it).
    const regions = dto.regions
      ? dto.regions.map((region) => this.normalizeRegion(region))
      : existing?.regions?.length
        ? existing.regions
        : [DEFAULT_REGION];

    // The default region must be one the binding is actually allowed to use;
    // otherwise callers that omit a region would operate outside the list.
    const requestedDefault = dto.defaultRegion ? this.normalizeRegion(dto.defaultRegion) : null;
    if (requestedDefault && !regions.includes(requestedDefault)) {
      throw new BadRequestException("Default region must be one of the configured regions");
    }
    const storedDefault = existing?.defaultRegion ? this.normalizeRegion(existing.defaultRegion) : null;
    const defaultRegion =
      requestedDefault || (storedDefault && regions.includes(storedDefault) ? storedDefault : regions[0]);

    // The rotation Lambda is account-scoped configuration, not identity:
    // omitted keeps the stored ARN, null clears it.
    const rotationLambdaArn =
      dto.rotationLambdaArn === undefined
        ? (existing?.rotationLambdaArn ?? null)
        : dto.rotationLambdaArn === null
          ? null
          : dto.rotationLambdaArn.trim();

    // The display name is platform-side metadata, not part of the identity
    // exchange: omitted keeps the stored name, null or blank clears it. A
    // rename therefore follows the same scope-edit path as the region list.
    const name = dto.name === undefined ? (existing?.name ?? null) : dto.name?.trim() || null;

    // Identity unchanged: this is a scope edit. Re-probing STS would couple a
    // region edit to STS availability (and to unrelated credential outages),
    // and leaving a draft open would keep the UI in "rebinding" for an
    // identity the user just re-confirmed.
    if (existing?.roleArn && existing.roleArn === roleArn) {
      return this.prisma.awsCrossAccountBinding.update({
        where: { id: existing.id },
        data: { name, defaultRegion, regions, rotationLambdaArn, pendingExternalId: null },
      });
    }

    // First access probes with the bootstrap draft; a replacement probes with
    // the pending draft. There is no third source of external IDs.
    const probeExternalId = existing?.roleArn ? existing.pendingExternalId : existing?.externalId || randomUUID();
    if (!probeExternalId) {
      throw new BadRequestException(
        "A pending external ID is required before the role ARN can change; start a rebind first",
      );
    }

    await this.assertRoleArnAvailable(accountId, roleArn);

    const identity = await this.sessions.verifyRoleAssumption({
      roleArn,
      externalId: probeExternalId,
      defaultRegion,
      sessionName: this.buildProbeSessionName(accountId),
    });
    this.assertIdentityMatchesAccount(accountId, identity);

    // One write replaces the identity value object, promotes the pending
    // external ID and clears the draft, so no mixed-generation row is ever
    // observable.
    const binding = existing
      ? await this.prisma.awsCrossAccountBinding.update({
          where: { id: existing.id },
          data: {
            roleArn,
            externalId: probeExternalId,
            pendingExternalId: null,
            roleName: identity.iamUserName ?? null,
            name,
            rotationLambdaArn,
            defaultRegion,
            regions,
            lastVerifiedAt: new Date(),
          },
        })
      : await this.prisma.awsCrossAccountBinding.create({
          data: {
            accountId,
            roleArn,
            externalId: probeExternalId,
            roleName: identity.iamUserName ?? null,
            name,
            rotationLambdaArn,
            defaultRegion,
            regions,
            lastVerifiedAt: new Date(),
          },
        });

    this.sessions.invalidate(binding.id);
    return binding;
  }

  /**
   * Start a two-phase identity replacement. The active identity keeps
   * serving while a pending external ID awaits the candidate role, so a
   * configuration change never leaves the consumers without credentials.
   * Idempotent: an open draft is returned as-is.
   */
  async startRebind(accountId: string): Promise<AwsCrossAccountBinding> {
    const existing = await this.getByAccountId(accountId);
    if (!existing?.roleArn) {
      throw new BadRequestException("AWS cross-account role is not configured for this account");
    }
    if (existing.pendingExternalId) {
      return existing;
    }
    return this.prisma.awsCrossAccountBinding.update({
      where: { id: existing.id },
      data: { pendingExternalId: randomUUID() },
    });
  }

  /** Abandon a pending identity replacement; the active identity is unaffected. */
  async cancelRebind(accountId: string): Promise<AwsCrossAccountBinding> {
    const existing = await this.getByAccountId(accountId);
    if (!existing) {
      throw new BadRequestException("AWS cross-account binding is not bootstrapped");
    }
    if (!existing.pendingExternalId) {
      return existing;
    }
    return this.prisma.awsCrossAccountBinding.update({
      where: { id: existing.id },
      data: { pendingExternalId: null },
    });
  }

  async verify(accountId: string): Promise<{
    binding: AwsCrossAccountBinding;
    identity: AwsCallerIdentity;
  }> {
    const existing = await this.getByAccountId(accountId);
    if (!existing?.roleArn) {
      throw new BadRequestException("AWS cross-account role is not configured for this account");
    }

    const credentials = this.sessions.resolveBindingCredentials(existing);
    const region = existing.defaultRegion || existing.regions[0] || DEFAULT_REGION;
    const identity = await getCallerIdentity(credentials, region).catch((error) => {
      throw this.sessions.toAssumptionException(error);
    });
    this.assertIdentityMatchesAccount(accountId, identity);

    const binding = await this.prisma.awsCrossAccountBinding.update({
      where: { id: existing.id },
      data: {
        roleName: identity.iamUserName || undefined,
        lastVerifiedAt: new Date(),
      },
    });

    return { binding, identity };
  }

  /**
   * Generate a new external ID. The customer must update the role trust
   * policy before verification can succeed again.
   */
  async rotateExternalId(accountId: string): Promise<AwsCrossAccountBinding> {
    const existing = await this.getByAccountId(accountId);
    if (!existing) {
      throw new BadRequestException("AWS cross-account binding is not bootstrapped");
    }

    const binding = await this.prisma.awsCrossAccountBinding.update({
      where: { id: existing.id },
      data: { externalId: randomUUID() },
    });
    this.sessions.invalidate(binding.id);
    return binding;
  }

  /**
   * Delete the account binding. Refused while any consumer still references
   * it: silently detaching consumers would leave projects pointing at
   * credentials that no longer exist.
   */
  async delete(accountId: string): Promise<void> {
    const existing = await this.getByAccountId(accountId);
    if (!existing) {
      return;
    }
    const usageCount = await this.prisma.awsCrossAccountBindingUsage.count({
      where: { bindingId: existing.id },
    });
    if (usageCount > 0) {
      throw new ConflictException(
        `This AWS account is referenced by ${usageCount} consumer(s); detach them before deleting the binding`,
      );
    }
    await this.prisma.awsCrossAccountBinding.delete({ where: { id: existing.id } });
    this.sessions.invalidate(existing.id);
  }

  /**
   * A role ARN identifies one role in one customer account; binding it to a
   * second account row would make the unique constraint surface as a 500.
   */
  private async assertRoleArnAvailable(accountId: string, roleArn: string): Promise<void> {
    const conflict = await this.prisma.awsCrossAccountBinding.findFirst({
      where: { roleArn, accountId: { not: accountId } },
      select: { accountId: true },
    });
    if (conflict) {
      throw new ConflictException("This role ARN is already bound to another AWS account");
    }
  }

  /** One-off pre-persist probe session, keyed by the customer account id. */
  private buildProbeSessionName(accountId: string): string {
    return `nightwatch-probe-${accountId}`.slice(0, 64);
  }

  /**
   * The account id is the binding's scope key, so it must describe the role's
   * real account. STS resolves the truth; a mismatch means the customer pasted
   * a role from a different account and must be rejected before persisting.
   */
  private assertIdentityMatchesAccount(accountId: string, identity: AwsCallerIdentity): void {
    if (identity.accountId && identity.accountId !== accountId) {
      throw new BadRequestException(
        `The role belongs to AWS account ${identity.accountId}, which does not match ${accountId}`,
      );
    }
  }

  private normalizeRegion(region: string): string {
    return region.trim().toLowerCase();
  }
}
