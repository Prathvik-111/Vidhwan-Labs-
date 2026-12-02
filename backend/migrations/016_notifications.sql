-- In-app notifications (the bell in the coach app header, for learners, coaches and admins).
-- Each row belongs to one person; only that person can read or mark it (row-level security on app_actor()).
-- The server creates them with role 'system' when something happens (new website enquiry, someone joins an
-- organisation, results are ready...). No message bodies from the public are copied here, only a short summary.
CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('enquiry_received','member_joined','joined_organisation','plan_ready','results_ready')),
  title text NOT NULL CHECK (char_length(title) <= 200),
  body text CHECK (char_length(body) <= 500),
  link text CHECK (link LIKE '/app%'),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id, created_at DESC);

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notifications_owner ON notifications;
DROP POLICY IF EXISTS notifications_system_insert ON notifications;
CREATE POLICY notifications_owner ON notifications USING (user_id = app_actor()) WITH CHECK (user_id = app_actor());
CREATE POLICY notifications_system_insert ON notifications FOR INSERT WITH CHECK (app_role() = 'system' OR user_id = app_actor());

GRANT SELECT, INSERT, UPDATE (read_at), DELETE ON notifications TO vidhwan_app;
