import type { Migration } from './types.js';

export default {
  version: 79,
  sql: `
-- Images uploaded to a dashboard (dashboards/assets.ts): a logo, a picture. Each is named by the start of its
-- SHA-256, so the same image uploaded twice is one; a copy of the dashboard copies them under the same names.
CREATE TABLE dashboard_assets (
  dashboard_id uuid NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  id text NOT NULL,
  name text NOT NULL,
  mime text NOT NULL,
  size integer NOT NULL,
  content bytea NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (dashboard_id, id)
);
`,
} satisfies Migration;
