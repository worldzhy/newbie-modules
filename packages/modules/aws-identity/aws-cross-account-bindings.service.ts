import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import type { AwsCrossAccountBinding } from "@generated/prisma/client";
import { UpsertAwsCrossAccountBindingDto, UpdateAwsCrossAccountBindingNameDto } from "./aws-cross-account-bindings.dto";
import { AwsCredentialsProvider, getDefaultCallerIdentity } from "./aws-sts.helper";
import { AwsBindingSessions, DEFAULT_REGION } from "./aws-binding-sessions";
import { AwsBindingRepository } from "./aws-binding-repository";
import { serializeAccount, serializeBinding, serializeConsumer } from "./aws-binding-serializers";

/** Binding row plus the usage consumer ids loaded alongside it. */
type BindingWithUsages = AwsCrossAccountBinding & { usages: { consumerId: string }[] };

/**
 * Credential-reference vocabulary: other modules point at a binding through an
 * opaque `"aws-binding:<id>"` string captured at their own registration time,
 * so resolving a subject to its credentials never requires rediscovering the
 * binding through the host's domain objects.
 */
export const AWS_BINDING_CREDENTIAL_REF_PREFIX = "aws-binding:";

/** Format the opaque credential reference naming one cross-account binding. */
export function awsBindingRef(bindingId: string): string {
  return `${AWS_BINDING_CREDENTIAL_REF_PREFIX}${bindingId}`;
}

export interface ResolvedAwsCredentials {
  bindingId: string;
  accountId: string;
  roleArn: string;
  roleName: string | null;
  defaultRegion: string;
  regions: string[];
  /** Rotation Lambda ARN configured for this account, or null when absent. */
  rotationLambdaArn: string | null;
  /**
   * Lazy temporary-credential source for AWS SDK clients. The implementation
   * re-reads the binding on every session exchange, caches the assumed
   * session, and refreshes it before expiry, so clients can be long-lived
   * without ever seeing a long-lived secret.
   */
  credentials: AwsCredentialsProvider;
}

@Injectable()
export class AwsCrossAccountBindingsService {
  private readonly logger = new Logger(AwsCrossAccountBindingsService.name);
  private readonly sessions: AwsBindingSessions;
  private readonly bindings: AwsBindingRepository;
  private defaultIdentityPromise: Promise<string | null> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {
    this.sessions = new AwsBindingSessions(this.prisma, this.logger);
    this.bindings = new AwsBindingRepository(this.prisma, this.sessions);
  }

  /**
   * Host default credentials (SDK default credential chain). All default
   * plane AWS clients receive this provider so identity resolution has a
   * single, testable exit point.
   */
  resolveDefaultCredentials(): AwsCredentialsProvider {
    return this.sessions.resolveDefaultCredentials();
  }

  // Account-scoped operations (identity + usage scope)

  async listAccountCredentials() {
    const [bindings, defaultAccountId] = await Promise.all([
      this.prisma.awsCrossAccountBinding.findMany({
        orderBy: { accountId: "asc" },
        include: { usages: { select: { consumerId: true } } },
      }),
      this.resolveDefaultAccountId(),
    ]);
    return {
      accounts: (bindings as BindingWithUsages[]).map(({ usages, ...binding }) => ({
        ...serializeBinding(binding),
        consumerIds: usages.map((usage) => usage.consumerId),
      })),
      defaultAccountId,
    };
  }

  /**
   * Credential reference of every configured account: the opaque reference
   * resolves back through resolveCredentialByRef, so a caller that stores one
   * never needs the binding record itself. Accounts without a saved role ARN
   * are omitted because their reference could not be resolved.
   */
  async listAccountCredentialRefs() {
    const bindings = await this.prisma.awsCrossAccountBinding.findMany({
      where: { roleArn: { not: null } },
      orderBy: { accountId: "asc" },
      select: { id: true, accountId: true, name: true },
    });
    return {
      accountCredentialRefs: bindings.map((binding) => ({
        accountId: binding.accountId,
        name: binding.name,
        credentialRef: awsBindingRef(binding.id),
      })),
    };
  }

  async getAccountCredential(accountId: string) {
    const binding = await this.bindings.getByAccountId(accountId);
    return serializeAccount(accountId, binding, await this.resolveDefaultAccountId());
  }

  /**
   * Create the binding row with just a generated external ID so customers
   * can paste it into the role trust policy before saving the role ARN.
   * Idempotent: an existing row (bootstrapped or fully configured) wins.
   */
  async bootstrapAccountCredential(accountId: string) {
    const binding = await this.bindings.bootstrap(accountId);
    return serializeAccount(accountId, binding, await this.resolveDefaultAccountId());
  }

  async upsertAccountCredential(accountId: string, dto: UpsertAwsCrossAccountBindingDto) {
    const binding = await this.bindings.update(accountId, dto);
    return serializeAccount(accountId, binding, await this.resolveDefaultAccountId());
  }

  /**
   * Rename an account. The display name is platform-side metadata, not part of
   * the identity exchange or the usage scope, so this path never probes STS and
   * works for accounts whose role has not been configured yet.
   */
  async renameAccount(accountId: string, dto: UpdateAwsCrossAccountBindingNameDto) {
    const binding = await this.bindings.rename(accountId, dto);
    return serializeAccount(accountId, binding, await this.resolveDefaultAccountId());
  }

  /**
   * Start a two-phase identity replacement. The active identity keeps
   * serving while a pending external ID awaits the candidate role, so a
   * configuration change never leaves the consumers without credentials.
   * Idempotent: an open draft is returned as-is.
   */
  async rebindAccountCredential(accountId: string) {
    const binding = await this.bindings.startRebind(accountId);
    return serializeAccount(accountId, binding, await this.resolveDefaultAccountId());
  }

  /** Abandon a pending identity replacement; the active identity is unaffected. */
  async cancelRebind(accountId: string) {
    const binding = await this.bindings.cancelRebind(accountId);
    return serializeAccount(accountId, binding, await this.resolveDefaultAccountId());
  }

  async verifyAccountCredential(accountId: string) {
    const { binding, identity } = await this.bindings.verify(accountId);
    return {
      ...serializeAccount(accountId, binding, await this.resolveDefaultAccountId()),
      verification: identity,
    };
  }

  /**
   * Generate a new external ID. The customer must update the role trust
   * policy before verification can succeed again.
   */
  async rotateExternalId(accountId: string) {
    const binding = await this.bindings.rotateExternalId(accountId);
    return serializeAccount(accountId, binding, await this.resolveDefaultAccountId());
  }

  /**
   * Delete the account binding. Refused while any consumer still references
   * it: silently detaching consumers would leave projects pointing at
   * credentials that no longer exist.
   */
  async deleteAccountCredential(accountId: string) {
    await this.bindings.delete(accountId);
    return { accountId, configured: false, credential: null, defaultAccountId: await this.resolveDefaultAccountId() };
  }

  // Consumer-scoped operations (references)

  /** The account binding referenced by a consumer, rendered for the consumer page. */
  async getConsumerCredential(consumerId: string) {
    const binding = await this.bindings.getByConsumerId(consumerId);
    return serializeConsumer(consumerId, binding, await this.resolveDefaultAccountId());
  }

  /**
   * Attach a consumer to a bootstrapped account (or move it to another one).
   * The account must exist so a typo cannot create a dangling reference.
   */
  async attachConsumerCredential(consumerId: string, accountId: string) {
    const binding = await this.bindings.getByAccountId(accountId);
    if (!binding) {
      throw new NotFoundException(`AWS account ${accountId} is not bootstrapped`);
    }
    await this.prisma.awsCrossAccountBindingUsage.upsert({
      where: { consumerId },
      create: { consumerId, bindingId: binding.id },
      update: { bindingId: binding.id },
    });
    return serializeConsumer(consumerId, binding, await this.resolveDefaultAccountId());
  }

  async detachConsumerCredential(consumerId: string) {
    await this.prisma.awsCrossAccountBindingUsage.deleteMany({ where: { consumerId } });
    return serializeConsumer(consumerId, null, await this.resolveDefaultAccountId());
  }

  /**
   * Resolve the cross-account role for consumption by other modules. The
   * caller's subject is the consumer id it already uses elsewhere; the
   * consumer -> account indirection stays inside this method so no consumer
   * module needs to know the account-scoped model.
   * Throws when no role is configured; the returned provider exchanges and
   * caches temporary credentials through STS AssumeRole.
   */
  async resolveProjectCredential(projectId: string): Promise<ResolvedAwsCredentials> {
    const binding = await this.bindings.getByConsumerId(projectId);
    if (!binding?.roleArn) {
      throw new BadRequestException("AWS cross-account role is not configured for this host scope");
    }
    return this.toResolvedCredentials(binding);
  }

  /**
   * Resolve the cross-account role by AWS account id. Account-scoped consumers
   * (e.g. aws-cloudwatch) address the binding directly instead of going through
   * a project usage row, so the account is the scope key end to end.
   * Throws when the account has no binding or no role configured.
   */
  async resolveAccountCredential(accountId: string): Promise<ResolvedAwsCredentials> {
    const binding = await this.bindings.getByAccountId(accountId);
    if (!binding?.roleArn) {
      throw new BadRequestException("AWS cross-account role is not configured for this account");
    }
    return this.toResolvedCredentials(binding);
  }

  /**
   * The rotation Lambda ARN configured for the account a consumer references.
   * Returns null (instead of throwing) when nothing is attached yet, so
   * callers can render a "not provisioned" state without treating it as an
   * error.
   */
  async resolveRotationLambdaArn(consumerId: string): Promise<string | null> {
    const binding = await this.bindings.getByConsumerId(consumerId);
    return binding?.rotationLambdaArn ?? null;
  }

  /**
   * Resolve a binding through its opaque credential reference
   * (`"aws-binding:<id>"`, see awsBindingRef). Consumers register the
   * reference once and resolve it here on every use; a reference whose binding
   * or role no longer exists throws, which the caller surfaces as-is.
   */
  async resolveCredentialByRef(credentialRef: string): Promise<ResolvedAwsCredentials> {
    if (!credentialRef.startsWith(AWS_BINDING_CREDENTIAL_REF_PREFIX)) {
      throw new BadRequestException(`Unsupported AWS credential reference "${credentialRef}"`);
    }
    const bindingId = credentialRef.slice(AWS_BINDING_CREDENTIAL_REF_PREFIX.length);
    const binding = await this.prisma.awsCrossAccountBinding.findUnique({ where: { id: bindingId } });
    if (!binding?.roleArn) {
      throw new BadRequestException(
        `AWS credential reference "${credentialRef}" does not resolve to a configured cross-account role`,
      );
    }
    return this.toResolvedCredentials(binding);
  }

  private toResolvedCredentials(binding: AwsCrossAccountBinding): ResolvedAwsCredentials {
    const regions = binding.regions?.length ? binding.regions : [DEFAULT_REGION];
    return {
      bindingId: binding.id,
      accountId: binding.accountId,
      roleArn: binding.roleArn!,
      roleName: binding.roleName,
      defaultRegion: binding.defaultRegion || regions[0],
      regions,
      rotationLambdaArn: binding.rotationLambdaArn,
      credentials: this.sessions.resolveBindingCredentials(binding),
    };
  }

  private async resolveDefaultAccountId(): Promise<string | null> {
    // The platform account ID is a static value. Prefer an explicit config
    // value so the backend does not need AWS credentials (or a successful STS
    // call) just to know its own account ID. Falls back to
    // sts:GetCallerIdentity when unset.
    const fromConfig = this.configService
      .get<{ platformAccountId?: string }>("modules.aws-identity")
      ?.platformAccountId?.trim();
    if (fromConfig) {
      return fromConfig;
    }
    if (!this.defaultIdentityPromise) {
      this.defaultIdentityPromise = getDefaultCallerIdentity(this.sessions.resolveDefaultCredentials())
        .then((identity) => identity.accountId)
        .catch((error: unknown) => {
          const name = (error as { name?: string })?.name ?? "UnknownError";
          this.logger.warn(`Default STS identity unavailable: name=${name}`);
          return null;
        });
      // Cached for the process lifetime, including null: the default account
      // does not change at runtime and every request would otherwise pay an
      // STS round trip (or a credential-chain timeout when AWS is unset).
    }
    return this.defaultIdentityPromise;
  }
}
