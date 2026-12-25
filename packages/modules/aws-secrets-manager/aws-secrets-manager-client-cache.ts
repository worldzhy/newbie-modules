import { Logger } from "@nestjs/common";
import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { AwsCrossAccountBindingsService } from "@modules/aws-identity/aws-cross-account-bindings.service";

/** Bounded TTL for cached AWS clients: bounds memory and self-heals rotated credentials. */
const CLIENT_CACHE_TTL_MS = 5 * 60 * 1000;
const CLIENT_CACHE_MAX_ENTRIES = 100;

export interface ProjectContext {
  client: SecretsManagerClient;
  region: string;
}

interface CachedClient {
  client: SecretsManagerClient;
  expiresAt: number;
}

/**
 * Per-project, per-region Secrets Manager client cache. The cache key is
 * secret-free: the AssumeRole provider refreshes temporary credentials inside
 * the long-lived SDK client.
 */
export class SecretsManagerClientCache {
  private readonly cache = new Map<string, CachedClient>();

  constructor(
    private readonly credentialService: AwsCrossAccountBindingsService,
    private readonly logger: Logger,
  ) {}

  async getProjectContext(projectId: string, region?: string): Promise<ProjectContext> {
    const credential = await this.credentialService.resolveProjectCredential(projectId);
    const resolvedRegion = region ?? credential.defaultRegion;
    const cacheKey = `${projectId}:${resolvedRegion}`;
    const now = Date.now();

    const cached = this.cache.get(cacheKey);
    if (cached) {
      if (cached.expiresAt > now) {
        return { client: cached.client, region: resolvedRegion };
      }
      this.cache.delete(cacheKey);
      this.disposeClient(cached.client);
    }

    const client = new SecretsManagerClient({
      region: resolvedRegion,
      credentials: credential.credentials,
    });

    // Bounded LRU-ish eviction: Map preserves insertion order, so the first
    // key is the oldest entry. TTL expiry bounds staleness after credential
    // rotation; the entry cap bounds memory across projects/regions.
    if (this.cache.size >= CLIENT_CACHE_MAX_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = this.cache.get(oldestKey);
        this.cache.delete(oldestKey);
        if (oldest) {
          this.disposeClient(oldest.client);
        }
      }
    }

    this.cache.set(cacheKey, { client, expiresAt: now + CLIENT_CACHE_TTL_MS });
    return { client, region: resolvedRegion };
  }

  /** Best-effort socket cleanup for evicted clients; never throws. */
  private disposeClient(client: SecretsManagerClient): void {
    try {
      client.destroy();
    } catch (error) {
      this.logger.debug(`Failed to close an evicted AWS client: ${(error as Error)?.name ?? "UnknownError"}`);
    }
  }
}
