-- Serialized Error.cause chain reported with error events (ADR-097).
-- Forward migration: additive column, existing rows default to empty.
ALTER TABLE backend_monitor_error_logs
  ADD COLUMN IF NOT EXISTS cause String DEFAULT '';
