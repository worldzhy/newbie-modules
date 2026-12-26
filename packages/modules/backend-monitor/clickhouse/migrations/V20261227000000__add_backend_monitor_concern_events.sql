-- Business concern events reported through POST /backend-monitor/ingest
-- (newbie-modules ADR-102). Ingest only stores the events; host consumers
-- project catalog rows and alert lifecycles from this table.

CREATE TABLE IF NOT EXISTS backend_monitor_concern_events
(
    application_id     UUID,
    installation_id    UUID DEFAULT '00000000-0000-0000-0000-000000000000',
    -- Concern key, convention <domain>.<event>.
    key                LowCardinality(String),
    -- firing | resolved.
    state              LowCardinality(String),
    -- Five-level severity as reported; empty means the consumer defaults it.
    severity           LowCardinality(String) DEFAULT '',
    message            String DEFAULT '',
    -- JSON text of the shallow key/value payload; empty when omitted.
    data               String DEFAULT '',
    env                LowCardinality(String) DEFAULT '',
    instance_id        String DEFAULT '',
    app_version        LowCardinality(String) DEFAULT '',
    -- Position inside the batch's concerns[] array; preserves report order.
    event_index        UInt16 DEFAULT 0,
    -- Server receive time (concerns carry no client timestamp).
    occurred_at        DateTime64(3, 'UTC'),
    ingested_at        DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = MergeTree()
PARTITION BY toYYYYMM(occurred_at)
ORDER BY (ingested_at, installation_id, event_index, key)
TTL occurred_at + INTERVAL 90 DAY
SETTINGS index_granularity = 8192;
