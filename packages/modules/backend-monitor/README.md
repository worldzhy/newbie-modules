# newbie.backend-monitor

Backend application monitoring ingestion for nightwatch.

## Responsibilities

- `POST /backend-monitor/ingest` (`@NoGuard`) — batched request metrics + error
  reports authenticated by a **BackendMonitorInstallation** report token sent as
  `X-Backend-Monitor-Token`, stored in ClickHouse `backend_monitor_request_logs` /
  `backend_monitor_error_logs`. Batch-level optional fields: `runtime` (refreshes
  the installation's reporter family fact) and the collector self-observability
  counters `droppedEvents` / `failedBatches`; error events carry an optional
  `cause` (serialized `Error.cause` chain). See ADR-097.
- `GET /backend-monitor/request-logs` / `error-logs` — paginated, application-scoped
  log queries for the monitoring UI (query contract unchanged by the
  installation cutover).
- Host integration API (platform JWT):
  - `POST /backend-monitor/installations` — enroll; `{ label, externalRef?, env?, kind? }`,
    the plaintext token is returned **once**.
  - `GET /backend-monitor/installations` / `GET :id` — list / read
    (supports `?externalRef=` filter).
  - `POST /backend-monitor/installations/:id/token/regenerate` — rotate; new
    plaintext returned once.
  - `DELETE /backend-monitor/installations/:id` — soft revoke; subsequent ingest
    gets 401.

## Identity model (module-hub design §9.2, Phase 3)

The module owns its own token table, `BackendMonitorInstallation`
(PostgreSQL schema `"module/backend-monitor"`), instead of reading
`application.Agent` of type `SERVER_MONITOR`:

- token is a random UUID, only its SHA-256 hash is stored (`tokenHash`);
- `externalRef` is an opaque host tag the module never parses; the host-bound
  `MonitorApplicationRefResolver` port (`ports/application-ref.resolver.ts`)
  maps it to the `applicationId` stamped on every ClickHouse row. The module
  fails to boot when the port is unbound;
- liveness (`firstSeenAt` / `lastSeenAt`, online threshold 180s) and runtime
  facts (`env` / `appVersion` / `instanceId` / `kind`) are derived/refreshed on
  ingest (PG write throttled to 30s; positive/negative token caches 60s/10s).

The reporter side ships in `@newbie/core` (`BackendMonitorModule.forRoot`,
env `BACKEND_MONITOR_ENDPOINT` / `BACKEND_MONITOR_TOKEN`); it POSTs to
`/backend-monitor/ingest` with `X-Backend-Monitor-Token`.

## Storage

- PostgreSQL: module Prisma fragment in `prisma/schema.prisma` (assembly copy in
  the consuming project's `prisma/models/backend-monitor.prisma`).
- ClickHouse DDL is maintained in the consuming project under
  `clickhouse/migrations/` and applied manually with `clickhouse-client`
  (ClickHouse has no built-in migration runner). `installation_id UUID` was added
  after `application_id` in
  `20260930_add_installation_id_to_backend_monitor.sql`; `application_id` stays
  the leading partition/sort dimension.
