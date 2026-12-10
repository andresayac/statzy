import type { Migration } from './types.js';

export default {
  version: 65,
  sql: `
-- A person's conversations can be pinned to the top of their list and renamed;
-- a name they chose is not replaced by the wizard's.
ALTER TABLE conversations ADD COLUMN pinned_at timestamptz;
ALTER TABLE conversations ADD COLUMN title_edited boolean NOT NULL DEFAULT false;
CREATE INDEX conversations_list ON conversations (team_id, user_id, pinned_at DESC NULLS LAST, updated_at DESC);
`,
} satisfies Migration;
