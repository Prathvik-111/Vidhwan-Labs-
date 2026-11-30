-- ============================================================================
-- Migration: 20261128_001_initial_baseline
-- Owner: Platform Engineering (Vidhwan Labs)
-- Review Status: Baseline P0 + P1 Schema & RLS Contract
-- Backward Compatibility: Forward-only initial baseline
-- ============================================================================
-- Execution order (run via psql as vidhwan_migrator role):
--   1. \i ../schemas/01_core_tenancy_schema.sql
--   2. \i ../schemas/02_pack_and_content_schema.sql
--   3. \i ../schemas/03_learning_engine_schema.sql
--   4. \i ../schemas/04_operations_and_audit_schema.sql
--   5. \i ../rls/01_tenant_rls_policies.sql
--   6. Create initial monthly partitions for high-volume tables below
--
-- Corporate database (separate instance/database!):
--   1. \i ../schemas/05_corporate_enquiries_schema.sql
-- ============================================================================

-- Initial monthly partitions (2026-11 and 2026-12)
CREATE TABLE IF NOT EXISTS ai_usage_logs_2026_11
  PARTITION OF ai_usage_logs FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00');
CREATE TABLE IF NOT EXISTS ai_usage_logs_2026_12
  PARTITION OF ai_usage_logs FOR VALUES FROM ('2026-12-01 00:00:00+00') TO ('2027-01-01 00:00:00+00');

CREATE TABLE IF NOT EXISTS speech_usage_logs_2026_11
  PARTITION OF speech_usage_logs FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00');
CREATE TABLE IF NOT EXISTS speech_usage_logs_2026_12
  PARTITION OF speech_usage_logs FOR VALUES FROM ('2026-12-01 00:00:00+00') TO ('2027-01-01 00:00:00+00');

CREATE TABLE IF NOT EXISTS audit_events_2026_11
  PARTITION OF audit_events FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00');
CREATE TABLE IF NOT EXISTS audit_events_2026_12
  PARTITION OF audit_events FOR VALUES FROM ('2026-12-01 00:00:00+00') TO ('2027-01-01 00:00:00+00');

CREATE TABLE IF NOT EXISTS conversation_turns_2026_11
  PARTITION OF conversation_turns FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00');
CREATE TABLE IF NOT EXISTS conversation_turns_2026_12
  PARTITION OF conversation_turns FOR VALUES FROM ('2026-12-01 00:00:00+00') TO ('2027-01-01 00:00:00+00');

-- Database role split (Database Contract Section 13 & 16):
--   vidhwan_migrator   : Owns schema, runs migrations only.
--   vidhwan_app        : Restricted runtime role (NO BYPASSRLS, NO table ownership).
--   vidhwan_reporting  : Read-only approved reporting views only.
--   vidhwan_breakglass : Emergency audited administration only.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vidhwan_app') THEN
    CREATE ROLE vidhwan_app NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vidhwan_reporting') THEN
    CREATE ROLE vidhwan_reporting NOINHERIT NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO vidhwan_app, vidhwan_reporting;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO vidhwan_app;
REVOKE UPDATE, DELETE ON audit_events FROM vidhwan_app;
