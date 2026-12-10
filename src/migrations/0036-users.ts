import type { Migration } from './types.js';

export default {
  version: 36,
  sql: `
-- Two-step sign-in: a person's authenticator secret (sealed with the server's
-- key; set while setting it up, on once totp_enabled_at is set), the last time
-- step a code was used for (a code works once), and one-time recovery codes.
ALTER TABLE users ADD COLUMN totp_secret text;
ALTER TABLE users ADD COLUMN totp_enabled_at timestamptz;
ALTER TABLE users ADD COLUMN totp_last_step bigint;
CREATE TABLE user_recovery_codes (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at timestamptz,
  PRIMARY KEY (user_id, code_hash)
);
-- An organization may require it of its members who sign in with a password.
ALTER TABLE organizations ADD COLUMN require_two_factor boolean NOT NULL DEFAULT false;
-- A sign-in halfway: the password was right, and the code (or setting it up)
-- is still to come. Kept by the hash of its ticket, for a few minutes.
CREATE TABLE sign_in_tickets (
  ticket_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('code', 'enroll')),
  pending_secret text,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
`,
} satisfies Migration;
