import type { Migration } from './types.js';

export default {
  version: 51,
  sql: `
-- Who an application sees asking: the team's key (team), each person's own
-- account in it (person), or theirs and the team's key for whoever has not
-- connected one (person_or_team). Accounts are signed in with the
-- application's OAuth: the platform registers itself once per application
-- (oauth_client), and keeps each person's tokens, encrypted.
ALTER TABLE apps ADD COLUMN sign_in text NOT NULL DEFAULT 'team' CHECK (sign_in IN ('team', 'person', 'person_or_team'));
ALTER TABLE apps ADD COLUMN oauth_client text;
CREATE TABLE app_accounts (
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tokens text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, user_id)
);
-- A sign-in on its way: the person went to the application and comes back with a code.
CREATE TABLE app_sign_ins (
  state text PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verifier text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`,
} satisfies Migration;
