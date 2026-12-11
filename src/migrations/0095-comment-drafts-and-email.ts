import type { Migration } from './types.js';

export default {
  version: 95,
  sql: `
-- A thread started on a block only the draft had: a discussion among those who change the dashboard, never shown to
-- people who only read the published page. The threads of dashboards never published so far are all of that kind.
ALTER TABLE dashboard_comments ADD COLUMN on_draft boolean NOT NULL DEFAULT false;
UPDATE dashboard_comments c SET on_draft = true FROM dashboards d WHERE d.id = c.dashboard_id AND d.published_version IS NULL;

-- Emails of a kind a person turned off (comments), besides the bell.
ALTER TABLE notification_prefs ADD COLUMN email boolean NOT NULL DEFAULT true;
`,
} satisfies Migration;
