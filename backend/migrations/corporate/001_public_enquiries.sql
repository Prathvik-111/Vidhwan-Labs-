CREATE SCHEMA IF NOT EXISTS corporate_web;

CREATE TABLE IF NOT EXISTS corporate_web.public_enquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email_encrypted text NOT NULL,
  phone_encrypted text,
  organisation text NOT NULL,
  enquiry_type text NOT NULL,
  message_encrypted text NOT NULL,
  consent_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','closed','spam')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS public_enquiries_created_idx
  ON corporate_web.public_enquiries(created_at DESC);
