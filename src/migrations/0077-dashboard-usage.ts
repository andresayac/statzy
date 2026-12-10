import type { Migration } from './types.js';

export default {
  version: 77,
  sql: `
-- Who reads what (src/readership.ts): visits to a dashboard, per day and reader (a member's id, or 'link:' and a share
-- link's id), each counted once in half an hour. They go with the activity log's retention.
CREATE TABLE dashboard_opens (
  dashboard_id uuid NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  day date NOT NULL,
  reader text NOT NULL,
  opens integer NOT NULL DEFAULT 1,
  last_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (dashboard_id, day, reader)
);
CREATE INDEX dashboard_opens_day ON dashboard_opens (day);

-- Readers' names shown to a team's leads only when the organization turns it on: counts otherwise.
ALTER TABLE organizations ADD COLUMN usage_names boolean NOT NULL DEFAULT false;

-- When a person last signed in, for the members who no longer do; from their sessions so far.
ALTER TABLE users ADD COLUMN signed_in_at timestamptz;
UPDATE users u SET signed_in_at = s.at FROM (SELECT user_id, max(created_at) AS at FROM sessions GROUP BY user_id) s WHERE s.user_id = u.id;
`,
} satisfies Migration;
