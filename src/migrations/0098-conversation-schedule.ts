import type { Migration } from './types.js';

export default {
  version: 98,
  sql: `
-- The scheduled question a conversation is a run of: the team's shared list keeps the latest run of each.
-- No foreign key: runs stay grouped after their question is deleted.
ALTER TABLE conversations ADD COLUMN schedule_id uuid;
CREATE INDEX conversations_schedule ON conversations (schedule_id, created_at) WHERE schedule_id IS NOT NULL;
`,
} satisfies Migration;
