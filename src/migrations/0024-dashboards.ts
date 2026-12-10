import type { Migration } from './types.js';

export default {
  version: 24,
  sql: `
-- Who sees and edits a dashboard. Besides private (its owner) and team (every
-- member), an area dashboard is for the members of its area (and the team's
-- leads). Per-dashboard access extends what a role allows: a person granted
-- view sees it, one granted edit edits it whatever their role. edit_policy
-- 'listed' restricts editing to its owner, the people granted edit and the
-- team's leads.
ALTER TABLE dashboards DROP CONSTRAINT IF EXISTS dashboards_visibility_check;
ALTER TABLE dashboards ADD CONSTRAINT dashboards_visibility_check CHECK (visibility IN ('private', 'area', 'team'));
ALTER TABLE dashboards ADD COLUMN edit_policy text NOT NULL DEFAULT 'role' CHECK (edit_policy IN ('role', 'listed'));
CREATE TABLE dashboard_access (
  dashboard_id uuid NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_edit boolean NOT NULL DEFAULT false,
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (dashboard_id, user_id)
);
CREATE INDEX dashboard_access_user ON dashboard_access (user_id);
`,
} satisfies Migration;
