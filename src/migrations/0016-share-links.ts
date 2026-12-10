import type { Migration } from './types.js';

export default {
  version: 16,
  sql: `
-- Links that open a published dashboard for someone outside the team. Only the token's hash is kept.
CREATE TABLE share_links (
  id uuid PRIMARY KEY,
  prefix text NOT NULL UNIQUE,
  token_hash text NOT NULL UNIQUE,
  dashboard_id uuid NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT '',
  password_hash text,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  uses integer NOT NULL DEFAULT 0
);
CREATE INDEX share_links_dashboard ON share_links (dashboard_id);
-- An organization can turn share links off; the links it has stop working while it does.
ALTER TABLE organizations ADD COLUMN share_links boolean NOT NULL DEFAULT true;
`,
} satisfies Migration;
