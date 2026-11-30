-- Email-based authentication: signup verification, one-time sign-in codes, new-device login alerts.
-- These tables are keyed by user (pre-tenant, like auth_sessions / password_reset_tokens) and are only
-- touched by the auth module under role='system'; no tenant RLS applies.

-- 1. Verified email. Existing accounts are grandfathered as verified so nobody is locked out by this release.
ALTER TABLE users ADD COLUMN email_verified_at timestamptz;
UPDATE users SET email_verified_at = created_at WHERE email_verified_at IS NULL;

CREATE TABLE email_verification_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL UNIQUE,            -- sha256 of the emailed token; the token itself is never stored
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_verification_user_idx ON email_verification_tokens(user_id, created_at DESC);

-- 2. One-time sign-in codes. 6 digits is a small space, so the hash is keyed (HMAC with a server secret)
--    and each code allows a bounded number of wrong guesses before it is burned.
CREATE TABLE login_otps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  code_hash text NOT NULL,
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_otps_user_idx ON login_otps(user_id, created_at DESC);

-- 3. Browsers a user has signed in from (identified by a random httpOnly cookie, stored hashed).
--    A sign-in from a browser not in this list triggers a login alert email.
CREATE TABLE known_devices (
  user_id uuid NOT NULL REFERENCES users(id),
  device_hash text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, device_hash)
);

GRANT SELECT, INSERT, UPDATE ON email_verification_tokens, login_otps, known_devices TO vidhwan_app;
