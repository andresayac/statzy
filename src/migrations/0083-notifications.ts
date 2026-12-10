import type { Migration } from './types.js';

export default {
  version: 83,
  sql: `
-- What the app tells a person in its bell (notifications.ts): a mention, a review waiting, a schedule that stopped,
-- data that arrives late. Each in the team it happened in, read or not.
CREATE TABLE notifications (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  kind text NOT NULL,
  subject jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX notifications_user ON notifications (user_id, created_at DESC);

-- A kind of notification a person turned off: they are not shown it.
CREATE TABLE notification_prefs (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  in_app boolean NOT NULL,
  PRIMARY KEY (user_id, kind)
);
`,
} satisfies Migration;
