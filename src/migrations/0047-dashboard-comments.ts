import type { Migration } from './types.js';

export default {
  version: 47,
  sql: `
-- Comments on a block of a dashboard: a thread (thread_id null) and its
-- replies, who wrote each, the people it mentions, and whether the thread is
-- resolved. A deleted comment keeps its place in the thread, without its text.
CREATE TABLE dashboard_comments (
  id uuid PRIMARY KEY,
  dashboard_id uuid NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  block text NOT NULL,
  thread_id uuid REFERENCES dashboard_comments(id) ON DELETE CASCADE,
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  body text,
  mentions uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  CHECK ((deleted_at IS NULL) = (body IS NOT NULL))
);
CREATE INDEX dashboard_comments_dashboard ON dashboard_comments (dashboard_id, created_at);
`,
} satisfies Migration;
