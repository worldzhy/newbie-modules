import { BadRequestException, ConflictException } from "@nestjs/common";
import {
  ENV_GROUP_CUSTOM_ENV_FIELD,
  ENV_GROUP_PLATFORM_FIELD,
  ENV_GROUP_ROTATION_FIELD,
} from "./aws-secrets-manager.types";

/** One application's env group as read from AWS (no local mirror). */
export interface EnvGroupSnapshot {
  groupName: string;
  arn: string | null;
  exists: boolean;
  /** User-owned variables, written only through the PUT endpoint. */
  customEnv: Record<string, string>;
  /** Platform-owned variable names; values are never surfaced over HTTP. */
  platformKeys: string[];
  lastChangedAt: Date | null;
  createdAt: Date | null;
}

/** The three owned fields of a group secret document. */
export interface EnvGroupDocument {
  customEnv: Record<string, string>;
  platform: Record<string, string>;
  rotation?: unknown;
}

/**
 * Parse a group secret into its user-owned map, platform-owned map and the
 * reserved `__rotation` recipe. The document shape is
 * `{ "customEnv": {...}, "__platform": {...}, "__rotation": {...} }`;
 * malformed documents are rejected rather than silently coerced. A document
 * written before the `customEnv`/`__platform` split (flat `env`) is treated
 * as empty — there is deliberately no migration reader for it.
 */
export function parseGroupDocument(raw: string | undefined): EnvGroupDocument {
  if (raw === undefined) {
    return { customEnv: {}, platform: {} };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequestException("Env group secret is not valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BadRequestException("Env group secret is not a JSON object");
  }

  const document = parsed as Record<string, unknown>;
  return {
    customEnv: readStringMap(document[ENV_GROUP_CUSTOM_ENV_FIELD], ENV_GROUP_CUSTOM_ENV_FIELD),
    platform: readStringMap(document[ENV_GROUP_PLATFORM_FIELD], ENV_GROUP_PLATFORM_FIELD),
    rotation: document[ENV_GROUP_ROTATION_FIELD],
  };
}

/** Normalize one flat `string → string` group field; `undefined` maps to `{}`. */
function readStringMap(value: unknown, field: string): Record<string, string> {
  if (value === undefined) {
    return {};
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BadRequestException(`Env group secret has an unexpected ${field} field`);
  }

  const normalized: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") {
      throw new BadRequestException(`Env group secret contains a non-string value in ${field}`);
    }
    normalized[key] = entry;
  }
  return normalized;
}

/**
 * Reject custom keys that collide with platform-owned keys. The deployment
 * contract flattens `{ ...platform, ...customEnv }`; allowing a collision
 * would let a user-supplied value silently override a platform credential.
 */
export function assertNoPlatformCollision(customEnv: Record<string, string>, platform: Record<string, string>): void {
  const collisions = Object.keys(customEnv).filter((key) => key in platform);
  if (collisions.length > 0) {
    // Key names are non-sensitive; values are never included.
    throw new ConflictException(`Custom env keys shadow platform-managed keys: ${collisions.sort().join(", ")}`);
  }
}

/**
 * Build the group JSON with the three owned fields. `customEnv` and
 * `__platform` are always written (empty maps included); `__rotation` is
 * written only when present.
 */
export function buildGroupDocument(
  customEnv: Record<string, string>,
  platform: Record<string, string>,
  rotation: unknown,
): Record<string, unknown> {
  const document: Record<string, unknown> = {
    [ENV_GROUP_CUSTOM_ENV_FIELD]: customEnv,
    [ENV_GROUP_PLATFORM_FIELD]: platform,
  };
  if (rotation !== undefined) {
    document[ENV_GROUP_ROTATION_FIELD] = rotation;
  }
  return document;
}
