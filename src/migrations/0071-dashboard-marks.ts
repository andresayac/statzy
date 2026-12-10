import type { Migration } from './types.js';

export default {
  version: 71,
  sql: `
-- What a person keeps of each dashboard: whether it is a favourite, when they
-- last opened it and how many visits (an open counts again after half an
-- hour). Kept with the account, so favourites and recents follow the person
-- to every browser; the base of what people read.
CREATE TABLE dashboard_marks (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dashboard_id uuid NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  favourite boolean NOT NULL DEFAULT false,
  last_opened_at timestamptz,
  opens integer NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, dashboard_id)
);
CREATE INDEX dashboard_marks_recent ON dashboard_marks (user_id, last_opened_at DESC);
CREATE INDEX dashboard_marks_dashboard ON dashboard_marks (dashboard_id);
`,
} satisfies Migration;
