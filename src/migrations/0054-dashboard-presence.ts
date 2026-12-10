import type { Migration } from './types.js';

export default {
  version: 54,
  sql: `
-- Who has a dashboard's draft open now, each window of theirs a row: whether
-- they are editing it and the block they work on. A row not renewed for half
-- a minute no longer counts.
CREATE TABLE dashboard_presence (
  dashboard_id uuid NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  client text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  editing boolean NOT NULL DEFAULT false,
  block text,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (dashboard_id, client)
);
`,
} satisfies Migration;
