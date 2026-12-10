import type { Migration } from './types.js';

export default {
  version: 41,
  sql: `
-- How long an organization keeps what its people asked and did, in days:
-- assistant conversations and the activity log for as long as it exists
-- (null) unless an admin chooses; the query log ninety days, as before.
ALTER TABLE organizations ADD COLUMN keep_conversations_days integer CHECK (keep_conversations_days > 0);
ALTER TABLE organizations ADD COLUMN keep_query_log_days integer NOT NULL DEFAULT 90 CHECK (keep_query_log_days > 0);
ALTER TABLE organizations ADD COLUMN keep_activity_days integer CHECK (keep_activity_days > 0);
`,
} satisfies Migration;
