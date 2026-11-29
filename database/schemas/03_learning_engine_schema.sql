-- ============================================================================
-- Vidhwan Coaching Platform — Assessments, Mastery, Plans & Activity Sessions
-- Database Contract Section 4, 5, 10 & 11
-- ============================================================================

CREATE TABLE assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL REFERENCES learner_pack_profiles(id),
  template_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft', 'in_progress', 'submitted', 'expired', 'abandoned')),
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  submitted_at timestamptz,
  score_json jsonb,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE assessments ENABLE ROW LEVEL SECURITY;
CREATE INDEX assessments_profile_status_idx ON assessments (tenant_id, learner_pack_profile_id, status);
CREATE UNIQUE INDEX assessments_one_active_per_template_uidx
  ON assessments (learner_pack_profile_id, template_id)
  WHERE status = 'in_progress';

CREATE TABLE assessment_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  assessment_id uuid NOT NULL REFERENCES assessments(id),
  question_id uuid NOT NULL REFERENCES questions(id),
  ordinal integer NOT NULL CHECK (ordinal >= 1),
  presented_json jsonb NOT NULL,
  answer_json jsonb,
  client_sequence integer NOT NULL DEFAULT 0,
  evaluated_json jsonb,
  UNIQUE (assessment_id, ordinal)
);

ALTER TABLE assessment_items ENABLE ROW LEVEL SECURITY;

CREATE TABLE attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL REFERENCES learner_pack_profiles(id),
  activity_type text NOT NULL,
  item_id uuid NOT NULL,
  response_json jsonb NOT NULL,
  result_json jsonb NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  UNIQUE (tenant_id, learner_pack_profile_id, idempotency_key)
);

ALTER TABLE attempts ENABLE ROW LEVEL SECURITY;
CREATE INDEX attempts_profile_finished_idx
  ON attempts (tenant_id, learner_pack_profile_id, finished_at DESC);

CREATE TABLE mastery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL REFERENCES learner_pack_profiles(id),
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  value numeric(5,2) NOT NULL CHECK (value >= 0 AND value <= 100),
  confidence text NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
  attempts_count integer NOT NULL DEFAULT 0,
  formula_version text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (learner_pack_profile_id, node_id)
);

ALTER TABLE mastery ENABLE ROW LEVEL SECURITY;
CREATE INDEX mastery_tenant_node_val_idx ON mastery (tenant_id, node_id, value);

CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL REFERENCES learner_pack_profiles(id),
  plan_date date NOT NULL, -- Learner-local YYYY-MM-DD in profile timezone
  template_id text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'completed')),
  generated_reason_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (learner_pack_profile_id, plan_date)
);

ALTER TABLE plans ENABLE ROW LEVEL SECURITY;
CREATE INDEX plans_tenant_date_status_idx ON plans (tenant_id, plan_date, status);

CREATE TABLE plan_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  plan_id uuid NOT NULL REFERENCES plans(id),
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  activity_type text NOT NULL,
  estimate_minutes integer NOT NULL CHECK (estimate_minutes BETWEEN 1 AND 240),
  reason text NOT NULL,
  status text NOT NULL CHECK (status IN ('scheduled', 'in_progress', 'completed', 'skipped', 'failed', 'superseded')),
  ordinal integer NOT NULL CHECK (ordinal >= 1),
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, ordinal)
);

ALTER TABLE plan_items ENABLE ROW LEVEL SECURITY;

CREATE TABLE activity_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  learner_pack_profile_id uuid NOT NULL REFERENCES learner_pack_profiles(id),
  plan_item_id uuid REFERENCES plan_items(id),
  type text NOT NULL CHECK (type IN ('quiz', 'code', 'conversation', 'lesson', 'reflection')),
  config_snapshot jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('created', 'queued', 'active', 'closed', 'limit_reached', 'blocked', 'failed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

ALTER TABLE activity_sessions ENABLE ROW LEVEL SECURITY;
CREATE INDEX activity_sessions_profile_idx
  ON activity_sessions (tenant_id, learner_pack_profile_id, type, status);

CREATE TABLE code_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL REFERENCES activity_sessions(id),
  language text NOT NULL,
  source_encrypted bytea NOT NULL,
  result_json jsonb NOT NULL,
  runtime_ms integer,
  memory_kb integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE code_submissions ENABLE ROW LEVEL SECURITY;

-- Partitioned monthly per Database Contract Section 8
CREATE TABLE conversation_turns (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL REFERENCES activity_sessions(id),
  turn_no integer NOT NULL CHECK (turn_no >= 1),
  learner_text_encrypted bytea NOT NULL,
  ai_json_encrypted bytea NOT NULL,
  rubric_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at),
  UNIQUE (session_id, turn_no, created_at)
) PARTITION BY RANGE (created_at);

ALTER TABLE conversation_turns ENABLE ROW LEVEL SECURITY;
