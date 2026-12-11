import type { Migration } from './types.js';

export default {
  version: 87,
  sql: `
-- Incremental extracts: each run reads only the rows after the highest value of a column (the watermark) already in
-- the table, through a parameter of the dataset. With key columns, rows read again replace those with the same key;
-- without, new rows are added. watermark is the highest value written so far, as the database gave it; start_from
-- is where the first run starts. behind: the last run read as many rows as a run may, and the next one comes soon.
ALTER TABLE dataset_extracts DROP CONSTRAINT dataset_extracts_mode_check;
ALTER TABLE dataset_extracts ADD CONSTRAINT dataset_extracts_mode_check CHECK (mode IN ('append', 'replace', 'incremental'));
ALTER TABLE dataset_extracts
  ADD COLUMN watermark_column text,
  ADD COLUMN watermark_param text,
  ADD COLUMN watermark_type text CHECK (watermark_type IN ('date', 'datetime', 'int')),
  ADD COLUMN key_columns text[] NOT NULL DEFAULT '{}',
  ADD COLUMN overlap_minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN start_from text,
  ADD COLUMN watermark text,
  ADD COLUMN behind boolean NOT NULL DEFAULT false;
`,
} satisfies Migration;
