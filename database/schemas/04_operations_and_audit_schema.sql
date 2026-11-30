-- ============================================================================
-- Vidhwan Coaching Platform — Private Files, Partitioned Usage Logs & Audit
-- Database Contract Section 4, 6, 8 & 15
-- ============================================================================

CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  owner_membership_id uuid NOT NULL REFERENCES memberships(id),
  storage_key text NOT NULL UNIQUE, -- Non-guessable opaque key; never returned raw
  mime text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  scan_status text NOT NULL CHECK (scan_status IN ('pending', 'uploading', 'processing', 'clean', 'rejected', 'deleted')),
  expires_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE files ENABLE ROW LEVEL SECURITY;
CREATE INDEX files_tenant_owner_status_idx
  ON files (tenant_id, owner_membership_id, scan_status)
  WHERE deleted_at IS NULL;

-- Partitioned monthly; actor_hash is HMAC pseudonymous identifier
CREATE TABLE ai_usage_logs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  actor_hash text NOT NULL,
  feature text NOT NULL,
  model text NOT NULL,
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cost numeric(12,6), -- Nullable until provider reconciliation; never float
  cached boolean NOT NULL DEFAULT false,
  latency_ms integer NOT NULL CHECK (latency_ms >= 0),
  outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

ALTER TABLE ai_usage_logs ENABLE ROW LEVEL SECURITY;
CREATE INDEX ai_usage_logs_reporting_idx ON ai_usage_logs (tenant_id, pack_version_id, created_at DESC);

CREATE TABLE speech_usage_logs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  actor_hash text NOT NULL,
  type text NOT NULL CHECK (type IN ('stt', 'tts')),
  seconds numeric(10,2) NOT NULL CHECK (seconds >= 0),
  cost numeric(12,6),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

ALTER TABLE speech_usage_logs ENABLE ROW LEVEL SECURITY;
CREATE INDEX speech_usage_logs_reporting_idx ON speech_usage_logs (tenant_id, pack_version_id, created_at DESC);

-- Append-only immutable audit stream
CREATE TABLE audit_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),
  actor_id uuid REFERENCES users(id),
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
CREATE INDEX audit_events_tenant_created_idx ON audit_events (tenant_id, created_at DESC);
CREATE INDEX audit_events_target_idx ON audit_events (target_type, target_id);
