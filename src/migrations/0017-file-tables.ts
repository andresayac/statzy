import type { Migration } from './types.js';

export default {
  version: 17,
  sql: `
-- Files a team imported as tables (CSV, Excel, JSON). The rows live in the team's file store; this is who imported what.
CREATE TABLE file_tables (
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name text NOT NULL,
  file_name text NOT NULL,
  rows integer NOT NULL,
  columns jsonb NOT NULL DEFAULT '[]',
  imported_by uuid REFERENCES users(id) ON DELETE SET NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, name)
);
`,
} satisfies Migration;
