import type { Migration } from './types.js';

export default {
  version: 29,
  sql: `
-- A dashboard shared with another team of its organization: with its data (that
-- team opens the published version, read as whoever shared it) or as a template
-- (that team starts a dashboard of its own from it, with its own data).
CREATE TABLE dashboard_team_shares (
  id uuid PRIMARY KEY,
  dashboard_id uuid NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('data', 'template')),
  shared_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dashboard_id, team_id)
);
CREATE INDEX dashboard_team_shares_team ON dashboard_team_shares (team_id);
`,
} satisfies Migration;
