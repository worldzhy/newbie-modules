-- Rename the transcript table for the work-evaluation -> developer-evaluation
-- module rename (ADR-077). Forward-only: earlier migrations keep their
-- original names, so a fresh replay still ends at the new name.
RENAME TABLE work_evaluation_session_messages TO developer_evaluation_session_messages;
