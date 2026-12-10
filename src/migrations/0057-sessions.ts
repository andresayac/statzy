import type { Migration } from './types.js';

export default {
  version: 57,
  sql: `
-- Where each session was opened from and when it was last used: the person
-- sees their open sessions and ends the ones they do not know, and a session
-- unused for a week ends. Sessions open now count as used now.
ALTER TABLE sessions ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE sessions ADD COLUMN user_agent text NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN address text;
`,
} satisfies Migration;
