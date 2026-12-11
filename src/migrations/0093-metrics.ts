import type { Migration } from './types.js';

export default {
  version: 93,
  sql: `
-- The team's catalog of metrics: a name for a figure people mean the same way everywhere ("Revenue"), said as
-- an aggregate of a column of one of the team's datasets, over the rows a condition keeps. Drafted by a person or
-- the assistant; a lead certifies it, for the dataset version it reads then (a new version of the dataset leaves
-- it as it was certified, said to be on an older version, until a lead certifies it again).
CREATE TABLE metrics (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name text NOT NULL,
  title text NOT NULL,
  definition text NOT NULL DEFAULT '',
  dataset_id uuid NOT NULL REFERENCES datasets(id),
  column_name text,
  aggregate text NOT NULL CHECK (aggregate IN ('sum', 'avg', 'min', 'max', 'count')),
  row_filter text,
  format text,
  better text CHECK (better IN ('up', 'down')),
  synonyms text[] NOT NULL DEFAULT '{}',
  source text NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'assistant')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  certified_by uuid REFERENCES users(id) ON DELETE SET NULL,
  certified_at timestamptz,
  certified_version integer,
  UNIQUE (team_id, name)
);
CREATE INDEX metrics_dataset ON metrics (dataset_id);
CREATE INDEX metrics_created_by ON metrics (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX metrics_updated_by ON metrics (updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX metrics_certified_by ON metrics (certified_by) WHERE certified_by IS NOT NULL;
`,
} satisfies Migration;
