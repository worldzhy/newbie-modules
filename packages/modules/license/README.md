# license

Generic license capability module (ADR-103): products, licenses, machine-bound
devices, per-product Ed25519 signing keys and offline-verifiable license tokens.
No host product name, wire field interpretation or sealed-asset semantics live
here; consumers add those in their own application layer.

## Manifest

- `key: license`, `layer: capability`
- `wiring`: `license.module` / `LicenseModule`, `prisma/schema.prisma`, CLI namespace `license`
- `requires.modules`: `["security", "audit"]` (no dependency on `account`; `ownerUserId` is a plain scalar)
- `requires.env`: `LICENSE_SIGNING_KEY_ENCRYPTION_KEY` — base64-encoded 32-byte AES-256-GCM master key that encrypts stored signing private keys. No default: missing or malformed fails closed at signing/keygen time.
- `requires.config`: `license.signingKeyEncryptionKey` (references the env variable above)

## Data model (`@@schema("module/license")`)

| Model               | Purpose                                                                                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LicenseProduct`    | One product per `productKey` (immutable, unique); `tokenFormat` selects the codec; inactive products cannot issue tokens.                                                                                                                            |
| `License`           | One grant: unguessable public `licenseId`, required `productId`, optional scalar `ownerUserId`, `expiresAt`, `tokenTtlHours`, `minAppVersion`, `entitlements`, `maxDevices`, `revokedAt`. Expiry and revocation are derived facts; no status column. |
| `LicenseDevice`     | One machine binding: unguessable `deviceId`, `fingerprint`, optional `label`, `revokedAt`, `lastTokenIssuedAt`. At most one active device per fingerprint within a license (enforced in a transaction).                                              |
| `LicenseSigningKey` | Per-product Ed25519 key pair: raw 32-byte `publicKey` (hex), AES-256-GCM `privateKeyCipher`, `status` `ACTIVE` / `RETIRED`. Issuance reads only the product's single active key.                                                                     |

## Token format `ED25519_JSON_V1`

```
v1.<base64url-no-pad payload>.<base64url-no-pad signature>
```

The payload is UTF-8 JSON with fixed field order:
`schemaVersion`, `licenseId`, `deviceId`, `fingerprint`, `issuedAt` (epoch
seconds), `expiresAt` (epoch seconds), `tokenTtlHours`, `minAppVersion`,
`entitlements`, `keyWrap`. The Ed25519 signature covers the raw payload bytes.
`keyWrap` is an opaque claim: empty or base64url of exactly 32 bytes; the
module never interprets it.

Pre-sign checks fail closed: `expiresAt > issuedAt`, `tokenTtlHours > 0`,
`minAppVersion` dotted numeric, `entitlements` a string array, valid `keyWrap`.
Missing, malformed or undecryptable key material returns 503.

## HTTP API (strict RESTful, ADR-073)

Admin routes require `@RequirePermission(PermissionAction.*, Prisma.ModelName.License*)`:

| Method   | Path                                                      | Permission resource |
| -------- | --------------------------------------------------------- | ------------------- |
| `GET`    | `/license-products`                                       | `LicenseProduct`    |
| `POST`   | `/license-products`                                       | `LicenseProduct`    |
| `GET`    | `/license-products/:productKey`                           | `LicenseProduct`    |
| `PATCH`  | `/license-products/:productKey`                           | `LicenseProduct`    |
| `GET`    | `/licenses` (`?productId=&ownerUserId=&status=`)          | `License`           |
| `POST`   | `/licenses`                                               | `License`           |
| `GET`    | `/licenses/:licenseId`                                    | `License`           |
| `PATCH`  | `/licenses/:licenseId`                                    | `License`           |
| `DELETE` | `/licenses/:licenseId` (revokes license + active devices) | `License`           |
| `GET`    | `/licenses/:licenseId/devices`                            | `LicenseDevice`     |
| `POST`   | `/licenses/:licenseId/devices`                            | `LicenseDevice`     |
| `GET`    | `/licenses/:licenseId/devices/:deviceId`                  | `LicenseDevice`     |
| `DELETE` | `/licenses/:licenseId/devices/:deviceId`                  | `LicenseDevice`     |
| `POST`   | `/license-tokens` (`{ deviceId, keyWrap? }`)              | `License`           |

Self-service routes use `@RequireOwner()` (any authenticated caller, scoped to
`ownerUserId = req.user.userId`):

| Method | Path                   | Semantics                                                                                                                                                                                                                                                                                                                                                                                  |
| ------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`  | `/licenses/self`       | Returns the caller's own licenses (newest first): `licenseId`, `productKey`, `displayName`, derived `status` (`active` / `expired` / `revoked`), `expiresAt`, `revokedAt`, `maxDevices`, `activeDevices` and active device summaries (`deviceId`, `label`, `fingerprintPrefix`, `boundAt`, `lastTokenIssuedAt`).                                                                           |
| `POST` | `/license-tokens/self` | Body `{ productKey, fingerprint, licenseId?, label?, keyWrap?, term? }`. Resolves the caller's license (newest active for the product when `licenseId` is omitted), binds a device on first use or reuses the active device for that fingerprint, and returns a freshly signed token. With `term` (`month` / `quarter` / `year`) the license is provisioned or extended first (see below). |

`GET /licenses` accepts an optional `status` filter (`active` / `expired` /
`revoked`): revocation wins over expiry and `expiresAt <= now` counts as
expired; an unknown value is rejected with 400. Status is derived, never stored.

`licenseId` in paths and payloads is the public `License.licenseId`, not the
internal row id. Permission decisions live only in the controller; the service
receives `actorId` / `ownerUserId` scope parameters and never throws
`ForbiddenException` (a missing scope fails closed with 401 in the controller,
a scope mismatch is indistinguishable from not found).

Renewal contract: `POST /license-tokens/self` with the same `productKey` and
`fingerprint` returns a new token string even when called twice within the same
epoch second (`issuedAt` is nudged past the device's last issuance), so a client
can treat "token string changed" as "freshly issued". Device and license
revocation or expiry refuse issuance with 400.

Self-service provisioning contract: when `term` (`month` / `quarter` / `year`) is
given, the caller's license for the product is extended by the term
(`1` / `3` / `12` calendar months, clamped to the last day of the target month)
or created when none exists. An unexpired license stacks the term on its current
`expiresAt`; an expired one restarts from now. A newly created license uses the
provisioning defaults (`tokenTtlHours` 72, `minAppVersion` `0.1.0`, `maxDevices`
1, `entitlements` `[]`) and can be tuned later through the admin API. A revoked
license — the caller's only license for the product — is never reopened by
self-apply (400). Signing capability is checked before any write, so missing or
undecryptable key material returns 503 without creating or extending a license.

## Audit

Audit rows go through the `audit` module (`AuditLogService.record`) with finite
`AuditAction` verbs and events `license.product_created`,
`license.product_updated`, `license.created`, `license.updated`,
`license.revoked`, `license.device_bound`, `license.device_revoked`,
`license.issued`, `license.refreshed`, `license.signing_key_created`. Rows carry
ids and the operator only — never a token string, wrapped key or private key.

## CLI

```
newbie license product create --product <productKey> --name <displayName> [--format ED25519_JSON_V1]
newbie license keygen --product <productKey> [--rotate]
```

Both read `<cwd>/.env` (`PRISMA_DATABASE_URL`, `LICENSE_SIGNING_KEY_ENCRYPTION_KEY`)
and write through the host's generated Prisma client. `keygen` refuses to
replace an active key unless `--rotate` is given; it prints the raw 32-byte
public key (lowercase hex) and never prints the private key. The private key is
stored only as `privateKeyCipher`.
