# newbie.backend-monitor

Backend application monitoring ingestion and log queries.

## Responsibilities

- `POST /backend-monitor/ingest` (`@InstallationAuth("backend-monitor")`) — batched
  request metrics + error reports authenticated by an installation report token
  presented as `Authorization: Bearer <token>` (`X-Backend-Monitor-Token` is a
  deprecated alias accepted during the SDK migration window), stored in
  ClickHouse `backend_monitor_request_logs` / `backend_monitor_error_logs`.
  Batch-level optional fields: `runtime` (refreshes the installation's reporter
  family fact) and the collector self-observability counters `droppedEvents` /
  `failedBatches`; error events carry an optional `cause` (serialized
  `Error.cause` chain). See ADR-097.
  Optional `concerns[]` (ADR-101, ADR-102): business concern events (`key`,
  `state` firing/resolved, `severity`, `message`, shallow `data` ≤ 8192 JSON
  bytes) reported by `@devbie/backend-monitor-sdk` `reportConcern` /
  `resolveConcern`. At least one of `requests` / `errors` / `concerns` must be
  non-empty. The batch is accepted for all three; concerns are stored in
  ClickHouse `backend_monitor_concern_events` like requests and errors (with
  `event_index` preserving batch order and server `occurred_at`). Ingest only
  stores the events — catalog rows and alert lifecycles are projected by host
  consumers from the table.
- `GET /backend-monitor/request-logs` / `error-logs` — paginated, application-scoped
  log queries for the monitoring UI; optional `startTime` / `endTime` (ISO 8601,
  inclusive), `statusCode`, `env`, `instanceId` filters (ADR-099).
- `GET /backend-monitor/concern-events` — paginated concern event rows from
  `backend_monitor_concern_events` (ADR-102); optional `keyword` (key/message),
  exact `key`, `state`, `startTime` / `endTime`, `env`, `instanceId` filters.
- `GET /backend-monitor/concern-trend` — hourly concern event buckets
  (`bucket`, `firingCount`, `resolvedCount`, `totalCount`) sharing the overview
  window / `env` / `instanceId` filters; defaults to the last 24 hours (ADR-102).
- `GET /backend-monitor/overview` — windowed aggregates sharing the same optional
  window / `env` / `instanceId` filters: `requestCount`, `clientErrorCount`,
  `serverErrorCount`, `errorEventCount`, `concernEventCount`, `avgDurationMs`,
  `p95DurationMs` (ADR-100/102).
- Host integration API (platform JWT):
  - `POST /backend-monitor/installations` — enroll; `{ label, externalRef?, env?, runtime? }`,
    the plaintext token is returned **once**.
  - `GET /backend-monitor/installations` / `GET :id` — list / read
    (supports `?externalRef=` filter).
  - `POST /backend-monitor/installations/:id/token/regenerate` — rotate; new
    plaintext returned once.
  - `DELETE /backend-monitor/installations/:id` — soft revoke; subsequent ingest
    gets 401.

## Identity model

Identity and credentials live in the shared `Installation` row
(module/security, nightwatch-backend ADR-078). The module owns the 1:1 fact
table `BackendMonitorAgentState` (PostgreSQL schema `"module/backend-monitor"`),
which keeps only the self-reported facts:

- token is a random UUID; only its SHA-256 hash is stored (`tokenHash`) in the
  shared `Installation` row;
- `externalRef` is an opaque host tag the module never parses; the host-bound
  `BackendMonitorApplicationRefResolver` port (`ports/application-ref.resolver.ts`)
  maps it to the `applicationId` stamped on every ClickHouse row. The module
  fails to boot when the port is unbound;
- liveness (`firstSeenAt` / `lastSeenAt`, online threshold 180s) and runtime
  facts (`env` / `appVersion` / `instanceId` / `runtime`) plus the collector
  counters (`droppedEvents` / `failedBatches`) are derived/refreshed on ingest;
  the PostgreSQL write is throttled to 30s.

The reporter side ships in `@devbie/backend-monitor-sdk` (wired by
`@devbie/newbie` from `BACKEND_MONITOR_ENDPOINT` / `BACKEND_MONITOR_TOKEN`, or
the `NW_BACKEND_MONITOR_*` overrides); it POSTs to `/backend-monitor/ingest`
with `X-Backend-Monitor-Token`, which this module accepts as a deprecated
alias.

## Storage

- PostgreSQL: module Prisma fragment in `prisma/schema.prisma` (assembly copy in
  the consuming project's `prisma/models/backend-monitor.prisma`); the shared
  `Installation` table comes from the security module.
- ClickHouse: DDL ships in `clickhouse/migrations/V*.sql` and is applied by the
  clickhouse module's forward migration runner (ADR-008). The initial migration
  creates `backend_monitor_request_logs` / `backend_monitor_error_logs` with
  `installation_id UUID` after `application_id`; `application_id` stays the
  leading partition/sort dimension. `V20261226000000` adds the error `cause`
  column (ADR-097). `V20261227000000` adds `backend_monitor_concern_events`
  (ADR-102): one row per concern event, ordered by
  `(ingested_at, installation_id, event_index, key)` for cursor polling and
  kept for 90 days.
