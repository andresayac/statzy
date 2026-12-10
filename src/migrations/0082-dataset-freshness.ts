import type { Migration } from './types.js';

export default {
  version: 82,
  sql: `
-- How fresh a dataset's data must be (dataset-health.ts): the column that dates its rows, within how many hours its
-- newest row should be, and who asked, as whom the check reads it. Left out: never checked.
ALTER TABLE datasets ADD COLUMN expect jsonb;

-- What the last check found: the newest value, the rows, and whether that is on time.
CREATE TABLE dataset_health (
  dataset_id uuid PRIMARY KEY REFERENCES datasets(id) ON DELETE CASCADE,
  checked_at timestamptz NOT NULL DEFAULT now(),
  newest text,
  row_count bigint,
  status text NOT NULL CHECK (status IN ('ok', 'late', 'empty', 'failed', 'checking')),
  detail text
);
`,
} satisfies Migration;
