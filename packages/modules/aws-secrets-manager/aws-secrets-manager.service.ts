import { BadRequestException, HttpException, Injectable, Logger } from "@nestjs/common";
import { AwsCrossAccountBindingsService } from "@modules/aws-identity/aws-cross-account-bindings.service";
import {
  CancelRotateSecretCommand,
  CreateSecretCommand,
  DeleteSecretCommand,
  DescribeSecretCommand,
  GetSecretValueCommand,
  ListSecretsCommand,
  RotateSecretCommand,
  SecretsManagerClient,
  TagResourceCommand,
  UpdateSecretCommand,
} from "@aws-sdk/client-secrets-manager";
import type { DescribeSecretResponse } from "@aws-sdk/client-secrets-manager";
import {
  MANAGED_TAG_KEY,
  SECRET_TYPE_TAG_KEY,
  SecretType,
  SecretValueType,
  envGroupSecretName,
} from "./aws-secrets-manager.types";
import { DEFAULT_LIST_PAGE_SIZE } from "./aws-secrets-manager.dto";
import type { SecretValuePayload } from "./aws-secrets-manager.dto";
import { SecretsManagerClientCache } from "./aws-secrets-manager-client-cache";
import {
  assertNoPlatformCollision,
  buildGroupDocument,
  parseGroupDocument,
  type EnvGroupSnapshot,
} from "./aws-secrets-manager-env-group";
import {
  assertManaged,
  callAws,
  isAwsNotFound,
  toHttpException,
  toSecretResponse,
} from "./aws-secrets-manager-mappers";

export type { EnvGroupSnapshot } from "./aws-secrets-manager-env-group";

const DEFAULT_ROTATION_DAYS = 30;
const DELETE_RECOVERY_WINDOW_DAYS = 30;

/**
 * Stateless read-through proxy over AWS Secrets Manager. AWS is the single
 * source of truth: no local table mirrors secret metadata. Project scoping
 * comes from the per-project AWS credential (each project points at its own
 * account), and managed secrets carry `devbie:managed` / `devbie:secret-type` tags.
 */
@Injectable()
export class AwsSecretsManagerService {
  private readonly logger = new Logger(AwsSecretsManagerService.name);
  private readonly clients: SecretsManagerClientCache;

  constructor(private readonly credentialService: AwsCrossAccountBindingsService) {
    this.clients = new SecretsManagerClientCache(credentialService, this.logger);
  }

  /**
   * Returns a single AWS page (cursor pagination). The opaque nextToken must be
   * passed back by the caller; total count is unknown without a full scan and
   * is therefore not returned.
   */
  async listSecrets(params: { projectId: string; pageSize?: number; nextToken?: string; region?: string }) {
    const { client, region } = await this.clients.getProjectContext(params.projectId, params.region);

    const response = await callAws(
      () =>
        client.send(
          new ListSecretsCommand({
            Filters: [{ Key: "tag-key", Values: [MANAGED_TAG_KEY] }],
            MaxResults: params.pageSize ?? DEFAULT_LIST_PAGE_SIZE,
            ...(params.nextToken ? { NextToken: params.nextToken } : {}),
          }),
        ),
      this.logger,
    );

    const records = (response.SecretList ?? []).map((entry) => toSecretResponse(entry, region));
    return { records, nextToken: response.NextToken ?? null };
  }

  async getSecret(projectId: string, name: string, region?: string) {
    const { client, region: resolvedRegion } = await this.clients.getProjectContext(projectId, region);
    const entry = await this.describeManagedSecret(client, name);
    return toSecretResponse(entry, resolvedRegion);
  }

  async getSecretValue(
    projectId: string,
    name: string,
    region?: string,
  ): Promise<{ name: string; secretValue: SecretValuePayload; valueType: SecretValueType }> {
    const { client } = await this.clients.getProjectContext(projectId, region);
    // The project credential may see secrets provisioned outside this plane;
    // only rows this module created (carrying `devbie:managed`) are readable.
    await this.describeManagedSecret(client, name);
    const response = await callAws(
      () => client.send(new GetSecretValueCommand({ SecretId: name, VersionStage: "AWSCURRENT" })),
      this.logger,
    );

    // Value reads are audited by the controller as `secret.value_read` business
    // events (actor/IP/resource), so no log-plane audit is emitted here.

    // Binary secrets cannot be created from this plane; return them as base64
    // so externally provisioned binary secrets do not turn into a 400.
    if (response.SecretBinary) {
      return { name, secretValue: Buffer.from(response.SecretBinary).toString("base64"), valueType: "binary" };
    }

    const raw = response.SecretString;
    if (raw === undefined) {
      return { name, secretValue: "", valueType: "text" };
    }

    // Only JSON objects map to the structured valueType; JSON scalars/arrays
    // and any non-JSON text are surfaced verbatim as plain text.
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { name, secretValue: parsed as Record<string, unknown>, valueType: "json" };
      }
    } catch {
      // Not a JSON document: fall through to the verbatim text representation.
    }
    return { name, secretValue: raw, valueType: "text" };
  }

  async createSecret(params: {
    projectId: string;
    name: string;
    type: SecretType;
    description?: string;
    secretValue: SecretValuePayload;
    region?: string;
  }) {
    const { client, region } = await this.clients.getProjectContext(params.projectId, params.region);
    // Value and tags are written in a single atomic CreateSecret call, so no
    // compensating cleanup is needed on later failures.
    await callAws(
      () =>
        client.send(
          new CreateSecretCommand({
            Name: params.name,
            Description: params.description,
            SecretString: this.serializeSecretValue(params.secretValue),
            Tags: [
              { Key: MANAGED_TAG_KEY, Value: "true" },
              { Key: SECRET_TYPE_TAG_KEY, Value: params.type },
            ],
          }),
        ),
      this.logger,
    );
    return this.getSecret(params.projectId, params.name, region);
  }

  async updateSecret(
    projectId: string,
    name: string,
    data: { secretValue?: SecretValuePayload; description?: string; type?: SecretType; region?: string },
  ) {
    const { client, region } = await this.clients.getProjectContext(projectId, data.region);
    await this.describeManagedSecret(client, name);

    if (data.secretValue !== undefined || data.description !== undefined) {
      await callAws(
        () =>
          client.send(
            new UpdateSecretCommand({
              SecretId: name,
              ...(data.secretValue !== undefined ? { SecretString: this.serializeSecretValue(data.secretValue) } : {}),
              ...(data.description !== undefined ? { Description: data.description } : {}),
            }),
          ),
        this.logger,
      );
    }

    // TagResource overwrites the value of an existing tag key, so a type change
    // is a single call with no untag step.
    if (data.type !== undefined) {
      await callAws(
        () =>
          client.send(
            new TagResourceCommand({ SecretId: name, Tags: [{ Key: SECRET_TYPE_TAG_KEY, Value: data.type! }] }),
          ),
        this.logger,
      );
    }

    return this.getSecret(projectId, name, region);
  }

  async deleteSecret(projectId: string, name: string, region?: string) {
    const { client } = await this.clients.getProjectContext(projectId, region);
    await this.describeManagedSecret(client, name);
    // A 30-day recovery window is kept; recreating the same name inside the
    // window surfaces the AWS name-collision error unchanged.
    await callAws(
      () => client.send(new DeleteSecretCommand({ SecretId: name, RecoveryWindowInDays: DELETE_RECOVERY_WINDOW_DAYS })),
      this.logger,
    );
    return { name };
  }

  // --- Env group (one application = one group secret) ---

  /**
   * Read one application's env group. A missing secret is reported as
   * `exists: false` with empty values so the page can render the create form;
   * a secret at the composed name that this plane does not own stays 404
   * (same existence-hiding rule as by-name reads). Platform values are never
   * returned — only their names, so the UI can list read-only entries.
   */
  async getEnvGroup(projectId: string, groupId: string, region?: string): Promise<EnvGroupSnapshot> {
    const groupName = envGroupSecretName(projectId, groupId);
    const { client } = await this.clients.getProjectContext(projectId, region);

    let entry: DescribeSecretResponse;
    try {
      entry = await callAws(() => client.send(new DescribeSecretCommand({ SecretId: groupName })), this.logger);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 404) {
        return {
          groupName,
          arn: null,
          exists: false,
          customEnv: {},
          platformKeys: [],
          lastChangedAt: null,
          createdAt: null,
        };
      }
      throw error;
    }
    assertManaged(entry);

    const document = await this.readGroupDocument(client, groupName);
    return {
      groupName,
      arn: entry.ARN ?? null,
      exists: true,
      customEnv: document.customEnv,
      platformKeys: Object.keys(document.platform),
      lastChangedAt: entry.LastChangedDate ?? null,
      createdAt: entry.CreatedDate ?? null,
    };
  }

  /**
   * Replace the group's user-owned env map atomically (create on first save).
   * Platform-owned (`__platform`) and reserved (`__rotation`) fields are carried
   * over untouched, so credential rotation and future rotation tooling keep
   * working without this write path knowing about them. Custom keys that
   * shadow a platform key are rejected: the deployment contract flattens
   * `{ ...platform, ...customEnv }`, so a shadowing key would silently override
   * a platform credential.
   */
  async updateEnvGroup(params: {
    projectId: string;
    groupId: string;
    customEnv: Record<string, string>;
    region?: string;
  }): Promise<EnvGroupSnapshot> {
    const groupName = envGroupSecretName(params.projectId, params.groupId);
    const { client, region } = await this.clients.getProjectContext(params.projectId, params.region);
    const existing = await this.describeOptionalManagedSecret(client, groupName);

    if (existing) {
      const document = await this.readGroupDocument(client, groupName);
      assertNoPlatformCollision(params.customEnv, document.platform);
      const payload = buildGroupDocument(params.customEnv, document.platform, document.rotation);
      await callAws(
        () =>
          client.send(
            new UpdateSecretCommand({
              SecretId: groupName,
              SecretString: JSON.stringify(payload),
            }),
          ),
        this.logger,
      );
    } else {
      const payload = buildGroupDocument(params.customEnv, {}, undefined);
      await callAws(
        () =>
          client.send(
            new CreateSecretCommand({
              Name: groupName,
              SecretString: JSON.stringify(payload),
              Tags: [
                { Key: MANAGED_TAG_KEY, Value: "true" },
                { Key: SECRET_TYPE_TAG_KEY, Value: "GENERIC_SECRET" },
              ],
            }),
          ),
        this.logger,
      );
    }

    return this.getEnvGroup(params.projectId, params.groupId, region);
  }

  /**
   * Merge platform-managed variables (installation tokens/endpoints) into the
   * group's `__platform` field without touching custom user variables. `set`
   * keys overwrite existing platform values; `remove` keys are deleted from the
   * platform map. The `customEnv` and reserved `__rotation` fields are always
   * preserved. This is the single write path for installation credential
   * issuance/rotation — callers never touch the full group document, only the
   * platform-owned keys.
   */
  async mergePlatformEnvVars(params: {
    projectId: string;
    groupId: string;
    set?: Record<string, string>;
    remove?: string[];
    region?: string;
  }): Promise<EnvGroupSnapshot> {
    const groupName = envGroupSecretName(params.projectId, params.groupId);
    const { client, region } = await this.clients.getProjectContext(params.projectId, params.region);
    const existing = await this.describeOptionalManagedSecret(client, groupName);

    let currentPlatform: Record<string, string> = {};
    let customEnv: Record<string, string> = {};
    let rotation: unknown;
    if (existing) {
      const document = await this.readGroupDocument(client, groupName);
      customEnv = document.customEnv;
      currentPlatform = document.platform;
      rotation = document.rotation;
    }

    const nextPlatform = { ...currentPlatform };
    if (params.set) {
      Object.assign(nextPlatform, params.set);
    }
    if (params.remove?.length) {
      for (const key of params.remove) {
        delete nextPlatform[key];
      }
    }

    // Skip the AWS update when nothing changed and the group already exists —
    // avoids needlessly rotating the secret version. A non-existent group is
    // always created (empty maps if no set values were supplied).
    const setChanged = params.set ? !Object.entries(params.set).every(([k, v]) => currentPlatform[k] === v) : false;
    const removedAny =
      (params.remove?.length ?? 0) > 0 && (params.remove as string[]).some((k) => k in currentPlatform);
    const anyChange = setChanged || removedAny;

    // If the group doesn't exist yet, always create it — every application must
    // have a group on creation (ADR-005 §4), even if no platform-managed vars
    // are being set. A no-op merge against a non-existent group creates an
    // empty platform map and exits with arn/metadata populated.
    if (!existing) {
      const payload = buildGroupDocument(customEnv, nextPlatform, undefined);
      await callAws(
        () =>
          client.send(
            new CreateSecretCommand({
              Name: groupName,
              SecretString: JSON.stringify(payload),
              Tags: [
                { Key: MANAGED_TAG_KEY, Value: "true" },
                { Key: SECRET_TYPE_TAG_KEY, Value: "GENERIC_SECRET" },
              ],
            }),
          ),
        this.logger,
      );
      return this.getEnvGroup(params.projectId, params.groupId, region);
    }

    if (!anyChange) {
      return this.getEnvGroup(params.projectId, params.groupId, region);
    }

    const payload = buildGroupDocument(customEnv, nextPlatform, rotation);
    await callAws(
      () =>
        client.send(
          new UpdateSecretCommand({
            SecretId: groupName,
            SecretString: JSON.stringify(payload),
          }),
        ),
      this.logger,
    );

    return this.getEnvGroup(params.projectId, params.groupId, region);
  }

  async deleteEnvGroup(projectId: string, groupId: string, region?: string) {
    const groupName = envGroupSecretName(projectId, groupId);
    const { client } = await this.clients.getProjectContext(projectId, region);
    await this.describeManagedSecret(client, groupName);
    await callAws(
      () =>
        client.send(
          new DeleteSecretCommand({ SecretId: groupName, RecoveryWindowInDays: DELETE_RECOVERY_WINDOW_DAYS }),
        ),
      this.logger,
    );
    return { groupName };
  }

  /** Trigger an immediate rotation using the existing rotation configuration. */
  async rotateSecret(projectId: string, name: string, region?: string) {
    const { client } = await this.clients.getProjectContext(projectId, region);
    await this.describeManagedSecret(client, name);
    await callAws(() => client.send(new RotateSecretCommand({ SecretId: name })), this.logger);
    return this.getSecret(projectId, name, region);
  }

  async setRotation(projectId: string, name: string, data: { isEnabled: boolean; days?: number; region?: string }) {
    const { client, region } = await this.clients.getProjectContext(projectId, data.region);
    await this.describeManagedSecret(client, name);

    if (data.isEnabled) {
      const lambdaArn = await this.getRotationLambdaArn(projectId);
      if (!lambdaArn) {
        throw new BadRequestException(
          "Rotation Lambda ARN is not configured for the project's AWS account, cannot enable rotation",
        );
      }
      // RotateSecret both configures the rotation schedule and starts the first rotation.
      await callAws(
        () =>
          client.send(
            new RotateSecretCommand({
              SecretId: name,
              RotationLambdaARN: lambdaArn,
              RotationRules: { AutomaticallyAfterDays: data.days ?? DEFAULT_ROTATION_DAYS },
            }),
          ),
        this.logger,
      );
    } else {
      // CancelRotateSecret turns off automatic rotation and cancels any in-progress one.
      await callAws(() => client.send(new CancelRotateSecretCommand({ SecretId: name })), this.logger);
    }

    return this.getSecret(projectId, name, region);
  }

  // --- Helpers ---

  /** Objects are stored as JSON text; plain strings are stored verbatim. */
  private serializeSecretValue(secretValue: SecretValuePayload): string {
    return typeof secretValue === "string" ? secretValue : JSON.stringify(secretValue);
  }

  /** The rotation Lambda is account-scoped configuration, resolved through aws-identity. */
  private async getRotationLambdaArn(projectId: string): Promise<string | null> {
    return await this.credentialService.resolveRotationLambdaArn(projectId);
  }

  /**
   * The module only owns secrets it created. AWS permissions of a project
   * credential may reach unrelated secrets in the same account, so every
   * by-name read/write first proves the `devbie:managed` tag. An unmanaged
   * secret is reported as not found — the caller has no business knowing it
   * exists.
   */
  private async describeManagedSecret(client: SecretsManagerClient, name: string) {
    const entry = await callAws(() => client.send(new DescribeSecretCommand({ SecretId: name })), this.logger);
    assertManaged(entry);
    return entry;
  }

  /**
   * Like {@link describeManagedSecret}, but an absent secret returns undefined
   * so the caller can create it on first write. A secret that exists but was
   * not created by this plane is still rejected as not found.
   */
  private async describeOptionalManagedSecret(
    client: SecretsManagerClient,
    name: string,
  ): Promise<DescribeSecretResponse | undefined> {
    let entry: DescribeSecretResponse;
    try {
      entry = await client.send(new DescribeSecretCommand({ SecretId: name }));
    } catch (error) {
      if (isAwsNotFound(error)) {
        return undefined;
      }
      throw toHttpException(error, this.logger);
    }
    assertManaged(entry);
    return entry;
  }

  private async readGroupDocument(client: SecretsManagerClient, name: string) {
    const response = await callAws(
      () => client.send(new GetSecretValueCommand({ SecretId: name, VersionStage: "AWSCURRENT" })),
      this.logger,
    );
    return parseGroupDocument(response.SecretString);
  }
}
