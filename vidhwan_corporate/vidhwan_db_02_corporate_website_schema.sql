-- ============================================================================
-- Vidhwan Techno Solution / Vidhwan Labs - Corporate Website Database DDL
-- Contract: Database Contract - Product Boundary & Section 4 (public_enquiries)
-- Note: Independently deployable; must NOT share the coaching product database.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE public_enquiries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    email_encrypted text NOT NULL,
    phone_encrypted text,
    organisation text,
    enquiry_type text NOT NULL,
    message_encrypted text NOT NULL,
    consent_at timestamptz NOT NULL,
    spam_score numeric(6,4) NOT NULL DEFAULT 0,
    status text NOT NULL DEFAULT 'new',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX public_enquiries_created_status_idx ON public_enquiries (created_at DESC, status);
CREATE INDEX public_enquiries_consent_idx ON public_enquiries (consent_at);
