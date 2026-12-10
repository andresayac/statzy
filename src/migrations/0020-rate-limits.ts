import type { Migration } from './types.js';

export default {
  version: 20,
  sql: `
-- State that every server process shares and that outlives a restart.

-- Brakes on guessing (sign-in, password recovery, share-link passwords): attempts
-- per key in a window that starts with the key's first attempt. Keys can hold an
-- email or an address: only their SHA-256 is kept. subject_hash says what a key is
-- about (an email), so a new password lifts every brake on it at once.
CREATE TABLE rate_limits (
  key_hash text PRIMARY KEY,
  subject_hash text,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  count integer NOT NULL
);
CREATE INDEX rate_limits_subject ON rate_limits (subject_hash) WHERE subject_hash IS NOT NULL;

-- A share link opened with its password stays open in that browser for a while.
-- Only the hash of the key the browser holds is kept.
CREATE TABLE share_unlocks (
  key_hash text PRIMARY KEY,
  link_id uuid NOT NULL REFERENCES share_links(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX share_unlocks_link ON share_unlocks (link_id);

-- Assistant turns running now, on any process. A turn refreshes heartbeat_at while
-- it runs and deletes its row when it ends; the row of a process that died stops
-- counting once its heartbeat is old.
CREATE TABLE running_turns (
  conversation_id uuid PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  team_id uuid NOT NULL,
  process_id text NOT NULL,
  turn_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX running_turns_user ON running_turns (user_id);
CREATE INDEX running_turns_team ON running_turns (team_id);
`,
} satisfies Migration;
