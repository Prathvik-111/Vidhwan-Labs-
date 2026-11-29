-- ============================================================================
-- Vidhwan Corporate Website — Isolated Public Enquiries Database / Schema
-- Database Contract Section 1 & 4:
-- "The corporate website is independently deployable and must not share the
--  coaching product database. Integration is by public links, approved webhooks
--  or a narrowly scoped enquiry API only."
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS corporate_web;

CREATE TABLE corporate_web.public_enquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  email_encrypted bytea NOT NULL,
  phone_encrypted bytea,
  organisation text CHECK (organisation IS NULL OR char_length(trim(organisation)) <= 160),
  enquiry_type text NOT NULL CHECK (enquiry_type IN ('institution_pilot', 'hr_consulting', 'labs_waitlist', 'learning_programs', 'general')),
  message_encrypted bytea NOT NULL,
  consent_at timestamptz NOT NULL,
  spam_score numeric(4,2) NOT NULL DEFAULT 0.00,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'triaged', 'archived', 'purged')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX public_enquiries_status_created_idx
  ON corporate_web.public_enquiries (status, created_at DESC);
