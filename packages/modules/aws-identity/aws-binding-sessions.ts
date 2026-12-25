import { BadGatewayException, BadRequestException, HttpException, Logger } from "@nestjs/common";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import type { AwsCrossAccountBinding } from "@generated/prisma/client";
import {
  assumeRole,
  AwsCallerIdentity,
  AwsCredentialsProvider,
  AwsTemporaryCredentials,
  getCallerIdentity,
} from "./aws-sts.helper";

export const DEFAULT_REGION = "us-east-1";
const SESSION_NAME_PREFIX = "nightwatch-";
/** Refresh assumed sessions this long before STS reports them expired. */
const REFRESH_SAFETY_WINDOW_MS = 5 * 60 * 1000;
/** Fallback lifetime when STS omits an expiration (it never does in practice). */
const DEFAULT_SESSION_TTL_MS = 60 * 60 * 1000;

interface AssumedSession {
  credentials: AwsTemporaryCredentials;
  expiresAt: number;
}

/**
 * STS AssumeRole session cache for cross-account bindings plus the shared
 * host-default credential source. A binding's temporary credentials are
 * exchanged lazily, shared across concurrent callers, and refreshed before
 * expiry; a failed assumption evicts the cache entry so the next call retries.
 */
export class AwsBindingSessions {
  private readonly sessionCache = new Map<string, Promise<AssumedSession>>();
  /**
   * Single host-default credential source shared by every default-plane
   * client (S3/SES/SMS and the STS client used for AssumeRole). The SDK
   * memoizes and auto-refreshes the resolved credentials internally.
   */
  private readonly defaultCredentialsProvider: AwsCredentialsProvider = defaultProvider();

  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: Logger,
  ) {}

  /**
   * Host default credentials (SDK default credential chain). All default
   * plane AWS clients receive this provider so identity resolution has a
   * single, testable exit point.
   */
  resolveDefaultCredentials(): AwsCredentialsProvider {
    return this.defaultCredentialsProvider;
  }

  /**
   * Return unexpired temporary credentials for the binding role. Concurrent
   * callers share a single in-flight AssumeRole; a failed assumption evicts
   * the cache entry so the next call retries. The binding is re-read on
   * every exchange so an external-ID rotation takes effect without having
   * to rebuild long-lived SDK clients.
   */
  resolveBindingCredentials(binding: AwsCrossAccountBinding): AwsCredentialsProvider {
    return async () => {
      const session = await this.getAssumedSession(binding.id);
      return session.credentials;
    };
  }

  invalidate(bindingId: string): void {
    this.sessionCache.delete(bindingId);
  }

  /** One-off pre-persist probe: assume the candidate role and read its identity. */
  async verifyRoleAssumption(params: {
    roleArn: string;
    externalId: string;
    defaultRegion: string;
    sessionName: string;
  }): Promise<AwsCallerIdentity> {
    // Probe the assumption directly instead of persisting first; on success
    // the same identity response feeds the created/updated row.
    const { roleArn, externalId, defaultRegion, sessionName } = params;
    try {
      const { credentials } = await assumeRole({
        roleArn,
        externalId,
        region: defaultRegion,
        sessionName,
        defaultCredentials: this.defaultCredentialsProvider,
      });
      return await getCallerIdentity(credentials, defaultRegion);
    } catch (error) {
      throw this.toAssumptionException(error);
    }
  }

  /**
   * Map STS errors onto HTTP semantics. Only the non-sensitive error name and
   * AWS requestId are logged; raw SDK messages can contain account data.
   */
  toAssumptionException(error: unknown): Error {
    // The credential provider already maps STS failures through this method;
    // pass its HttpException through unchanged instead of mapping it twice
    // (which would degrade a 400 trust error into a 502).
    if (error instanceof HttpException) {
      return error;
    }
    const { name, $metadata } = (error ?? {}) as {
      name?: string;
      $metadata?: { httpStatusCode?: number; requestId?: string };
    };
    this.logger.warn(
      `STS AssumeRole failed: name=${name ?? "UnknownError"} ` +
        `status=${$metadata?.httpStatusCode ?? "n/a"} requestId=${$metadata?.requestId ?? "n/a"}`,
    );
    if (name === "AccessDenied" || name === "AccessDeniedException" || name === "InvalidIdentityToken") {
      return new BadRequestException(
        "The role could not be assumed. Verify the role ARN and that its trust policy allows the default account with this external ID.",
      );
    }
    return new BadGatewayException("STS AssumeRole request failed");
  }

  private async getAssumedSession(bindingId: string): Promise<AssumedSession> {
    const cached = this.sessionCache.get(bindingId);
    if (cached) {
      try {
        const session = await cached;
        if (session.expiresAt - REFRESH_SAFETY_WINDOW_MS > Date.now()) {
          return session;
        }
      } catch {
        // A failed probe is evicted below; fall through to a fresh attempt.
      }
      this.sessionCache.delete(bindingId);
    }

    const binding = await this.prisma.awsCrossAccountBinding.findUnique({ where: { id: bindingId } });
    if (!binding?.roleArn) {
      throw new BadRequestException("AWS cross-account role is not configured for this host scope");
    }
    const region = binding.defaultRegion || binding.regions[0] || DEFAULT_REGION;

    const sessionPromise = assumeRole({
      roleArn: binding.roleArn,
      externalId: binding.externalId,
      region,
      sessionName: this.buildSessionName(binding.id),
      defaultCredentials: this.defaultCredentialsProvider,
    })
      .then(({ credentials, expiration }) => ({
        credentials,
        expiresAt: expiration ? expiration.getTime() : Date.now() + DEFAULT_SESSION_TTL_MS,
      }))
      .catch((error: unknown) => {
        this.sessionCache.delete(bindingId);
        throw this.toAssumptionException(error);
      });

    this.sessionCache.set(bindingId, sessionPromise);
    return sessionPromise;
  }

  private buildSessionName(bindingId: string): string {
    // Role session names allow [A-Za-z0-9_=,.@-] and cap at 64 chars;
    // "nightwatch-" (11) + UUID (36) stays well within the limit.
    return `${SESSION_NAME_PREFIX}${bindingId}`.slice(0, 64);
  }
}
