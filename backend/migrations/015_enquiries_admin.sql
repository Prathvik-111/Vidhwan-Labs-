-- Website contact-form enquiries are reviewed by platform admins in the app (Admin -> Enquiries).
-- Anyone may submit one (the public endpoint inserts with role 'system'); only platform admins may read or
-- update them. Enforced here with row-level security, not only in application code.
ALTER TABLE corporate_enquiries ADD COLUMN IF NOT EXISTS enquiry_type text NOT NULL DEFAULT 'general';
ALTER TABLE corporate_enquiries ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE corporate_enquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE corporate_enquiries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS enquiries_insert ON corporate_enquiries;
DROP POLICY IF EXISTS enquiries_admin_read ON corporate_enquiries;
DROP POLICY IF EXISTS enquiries_admin_update ON corporate_enquiries;
CREATE POLICY enquiries_insert ON corporate_enquiries FOR INSERT WITH CHECK (true);
CREATE POLICY enquiries_admin_read ON corporate_enquiries FOR SELECT USING (app_role() = 'platform_admin');
CREATE POLICY enquiries_admin_update ON corporate_enquiries FOR UPDATE
  USING (app_role() = 'platform_admin') WITH CHECK (app_role() = 'platform_admin');

GRANT SELECT, UPDATE (status, updated_at) ON corporate_enquiries TO vidhwan_app;
