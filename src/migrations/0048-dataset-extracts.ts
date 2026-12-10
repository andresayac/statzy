import type { Migration } from './types.js';

export default {
  version: 48,
  sql: `
-- A dataset whose rows are saved on a schedule into a table of imported
-- files, as the lead who set it may read them: appended with the time of each
-- run (history), or replacing the table (a copy). Kept a number of days when
-- appended.
CREATE TABLE dataset_extracts (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  dataset_id uuid NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  table_name text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('append', 'replace')),
  every_minutes integer NOT NULL,
  keep_days integer,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  last_run_at timestamptz,
  last_status text CHECK (last_status IN ('ok', 'failed')),
  last_error text,
  last_rows integer,
  paused boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, table_name)
);
CREATE INDEX dataset_extracts_due ON dataset_extracts (next_run_at) WHERE NOT paused;
`,
} satisfies Migration;
