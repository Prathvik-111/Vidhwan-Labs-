CREATE TABLE IF NOT EXISTS reconciliation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  scope text NOT NULL,
  period text NOT NULL,
  reserved_cost numeric(12,6) NOT NULL DEFAULT 0,
  actual_cost numeric(12,6) NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('pending','reconciled','failed')),
  message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reconciliation_events_pending_idx
  ON reconciliation_events(status,created_at);
ALTER TABLE reconciliation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE reconciliation_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reconciliation_events
  USING (tenant_id=app_tenant()) WITH CHECK (tenant_id=app_tenant());
GRANT SELECT,INSERT,UPDATE ON reconciliation_events TO vidhwan_app;

CREATE TABLE IF NOT EXISTS backup_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_name text NOT NULL,
  restored_database text,
  status text NOT NULL CHECK (status IN ('pending','verified','failed')),
  evidence_json jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION create_speech_usage_partition(d date) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s date := date_trunc('month', d)::date;
BEGIN
  IF to_regclass('speech_usage') IS NULL THEN
    RETURN;
  END IF;
  EXECUTE format('CREATE TABLE IF NOT EXISTS %I (LIKE speech_usage INCLUDING ALL)',
                 'speech_usage_archive_' || to_char(s, 'YYYY_MM'));
END $$;
