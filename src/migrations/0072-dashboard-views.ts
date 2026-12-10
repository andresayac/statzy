import type { Migration } from './types.js';

export default {
  version: 72,
  sql: `
-- Filters a person saved under a name on a dashboard, as the address keeps
-- them: theirs, one of them opened by default, or shared by an editor with
-- everyone who sees the dashboard.
CREATE TABLE dashboard_views (
  id uuid PRIMARY KEY,
  dashboard_id uuid NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  query text NOT NULL DEFAULT '',
  is_default boolean NOT NULL DEFAULT false,
  shared boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dashboard_id, user_id, name)
);
CREATE INDEX dashboard_views_dashboard ON dashboard_views (dashboard_id);
-- One default each per person and dashboard.
CREATE UNIQUE INDEX dashboard_views_default ON dashboard_views (dashboard_id, user_id) WHERE is_default;
`,
} satisfies Migration;
