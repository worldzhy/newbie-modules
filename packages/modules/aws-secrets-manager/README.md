# AWS Secrets Manager Module

A stateless read-through proxy over AWS Secrets Manager. AWS is the single source of truth for all secret data — this module keeps **no local database mirror** of secret metadata.

## Design

- **Read-through proxy**: every endpoint resolves the project's account binding (via the `aws-identity` module) and calls AWS Secrets Manager directly. Isolation comes from the assumed role; projects that reference the same account share the account boundary and are separated by platform authorization.
- **Tag-based contract**: managed secrets carry two tags, written atomically at creation time:
  - `devbie:managed=true` — marks the secret as visible to this management plane
  - `devbie:secret-type=<TYPE>` — one of `RDS_CREDENTIALS`, `DOCUMENTDB_CREDENTIALS`, `AWS_API_KEY`, `GENERIC_SECRET`; consumed by the rotation Lambda to pick a strategy
- **No infrastructure deployment in the API process**: the rotation Lambda is deployed in the customer account either from the AWS account card (CloudFormation one-click) or with the `newbie secrets deploy-rotation` CLI command. Its ARN is stored on the account binding (`rotationLambdaArn` in the `aws-identity` module), not on the project: the Lambda is an account-level resource shared by every project that references the account.

## API Endpoints

All routes live under `/aws-secrets-manager/secrets` and are keyed by secret **name** (there is no local id). Every endpoint requires a `projectId` (query or body) to resolve the AWS credential; an optional `region` overrides the credential default region.

| Method | Path                                          | Purpose                                               |
| ------ | --------------------------------------------- | ----------------------------------------------------- |
| POST   | `/aws-secrets-manager/secrets`                | Create a secret (value + tags in one atomic call)     |
| GET    | `/aws-secrets-manager/secrets`                | List managed secrets (one cursor page, metadata only) |
| GET    | `/aws-secrets-manager/secrets/:name`          | Secret metadata                                       |
| GET    | `/aws-secrets-manager/secrets/:name/value`    | Decrypted secret value (AWSCURRENT)                   |
| PATCH  | `/aws-secrets-manager/secrets/:name`          | Update value / description / type                     |
| DELETE | `/aws-secrets-manager/secrets/:name`          | Delete with a 30-day recovery window                  |
| POST   | `/aws-secrets-manager/secrets/:name/rotate`   | Trigger an immediate rotation                         |
| POST   | `/aws-secrets-manager/secrets/:name/rotation` | Enable / disable automatic rotation                   |

Secret names must match `^[a-zA-Z0-9_+=.@-]{1,512}$` (no slash — the name is a URL path parameter).

## Env groups (one application = one secret)

ADR-005 §4 defines an application-scoped env group: one application owns one secret named `nw/<projectId>/<groupId>/env`, where `groupId` is the host application id passed by the caller (the module treats it as an opaque owner reference and never interprets it). The value is a single JSON document split by ownership:

```json
{
  "customEnv": { "APP_ENV": "production", "DB_PASS": "..." },
  "__platform": { "NW_HEALTH_TOKEN": "...", "NW_HEALTH_ENDPOINT": "..." },
  "__rotation": { "engine": "postgres", "passwordKey": "DB_PASS" }
}
```

- `customEnv` is the user-owned flat `string → string` map. It is the **only** field the PUT endpoint writes; the GET response returns it verbatim.
- `__platform` is platform-owned (installation tokens/endpoints) and is written **only** by `AwsSecretsManagerService.mergePlatformEnvVars`. The HTTP read path returns just its key names (`platformKeys`), never its values.
- `__rotation` is the reserved rotation recipe from ADR-005 §5. Every group write preserves it verbatim; it is never exposed as an env variable.
- **Deployment contract (documented, not implemented here):** a deployment flattens `{ ...__platform, ...customEnv }` into the process environment. Because PUT rejects custom keys that already exist in `__platform` (409), a collision cannot silently override a platform credential.
- Platform keys are namespaced with `NW_` (e.g. `NW_HEALTH_TOKEN`), since runtime-injected variables cannot use the build-time-only `NEXT_PUBLIC_` prefix and bare names collide with ordinary application variables.
- No local table mirrors the group: `CreatedDate` / `LastChangedDate` come from AWS.

| Method | Path                                               | Purpose                                                              |
| ------ | -------------------------------------------------- | -------------------------------------------------------------------- |
| GET    | `/aws-secrets-manager/secrets/groups/:groupId/env` | Read `customEnv` + `platformKeys`; `exists: false` when it is absent |
| PUT    | `/aws-secrets-manager/secrets/groups/:groupId/env` | Replace `customEnv` atomically (creates on first save)               |
| DELETE | `/aws-secrets-manager/secrets/groups/:groupId/env` | Delete with a 30-day recovery window                                 |

`GET` and `DELETE` take `projectId` as a query parameter; `PUT` takes `{ projectId, customEnv, region? }` as the body. Group rotation (`__rotation`-aware Lambda) is deferred; the by-name rotation endpoints still target individual secrets.

## Pagination

The list endpoint uses AWS-native cursor pagination (there is no total count — AWS cannot return one without a full scan):

- Request: optional `pageSize` (1–100, default 100) and `nextToken`.
- Response: `{ records, nextToken }`; `nextToken` is `null` on the last page, otherwise pass it back unchanged to fetch the next page.

## Secret values

The write path (create / update) accepts `secretValue` as either:

- a JSON object — stored as a JSON document, or
- a non-empty plain-text string — stored verbatim.

The value endpoint returns `{ name, secretValue, valueType }` where `valueType` is:

- `json` — `SecretString` parsed into an object;
- `text` — `SecretString` returned verbatim (plain text, or a non-object JSON document such as an array or scalar);
- `binary` — externally provisioned `SecretBinary`, re-encoded as base64 (binary values cannot be created from this plane).

## Audit trail

All sensitive operations write business audit rows through the audit module's `AuditLogService` (`action` = the operation verb, `resourceType: "AwsSecret"`, `resourceId` = secret name, with actor / IP / user agent):

| Event                        | Trigger                             |
| ---------------------------- | ----------------------------------- |
| `secret.value_read`          | GET value (success and failure)     |
| `secret.created`             | create secret                       |
| `secret.updated`             | update value / description / type   |
| `secret.deleted`             | delete secret                       |
| `secret.rotated`             | immediate rotation                  |
| `secret.rotation_configured` | enable / disable automatic rotation |
| `env_group.value_read`       | GET group env map                   |
| `env_group.updated`          | PUT group env map                   |
| `env_group.deleted`          | DELETE group                        |

The mutating and value-read routes emit their own business audit events for every outcome, which is why they pass the audit coverage detector without any generic HTTP audit row. Detail payloads contain only projectId, region, type, changed field **names**, enabled/days, `valueType`, or a failure `reason`/`statusCode` — **never secret values or raw AWS error messages**. List and metadata reads are not audited.

## Rotation

- Enabling rotation calls `RotateSecret` with the Lambda ARN from Project Settings and a day interval (default 30); AWS both configures the schedule and starts the first rotation.
- Disabling calls `CancelRotateSecret`, which turns off automatic rotation and cancels any in-progress one.
- The rotation Lambda source ships inside the `@devbie/aws-secrets-cli` package (deployed via `newbie secrets deploy-rotation`) and routes strategies by reading the `devbie:secret-type` tag via `DescribeSecret`.

## Error mapping

AWS SDK errors are mapped without leaking raw AWS messages: `ResourceNotFoundException` → 404, `ResourceExistsException` → 409, `InvalidParameter/InvalidRequest/Validation` → 400, everything else → 502.
