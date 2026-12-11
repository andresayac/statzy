import type { Migration } from './types.js';

export default {
  version: 88,
  sql: `
-- The columns a dataset gives now against the ones saved with it, checked once a day for the datasets in use: the
-- names gone (missing), the ones whose type changed, the new ones; failed when it no longer runs. billed: its
-- connection charges for every query, so it is not checked; unused: nothing reads it. columns: what the check saw.
CREATE TABLE dataset_schema (
  dataset_id uuid PRIMARY KEY REFERENCES datasets(id) ON DELETE CASCADE,
  checked_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('ok', 'changed', 'failed', 'billed', 'unused', 'checking')),
  columns jsonb,
  missing jsonb NOT NULL DEFAULT '[]',
  changed jsonb NOT NULL DEFAULT '[]',
  added jsonb NOT NULL DEFAULT '[]',
  detail text
);
CREATE INDEX dataset_schema_checked ON dataset_schema (checked_at);
`,
} satisfies Migration;
