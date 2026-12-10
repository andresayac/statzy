import type { Migration } from './types.js';

export default {
  version: 66,
  sql: `
-- A conversation branched from another before one of its turns: asked again, or with the question changed.
ALTER TABLE conversations ADD COLUMN forked_from uuid REFERENCES conversations(id) ON DELETE SET NULL;
ALTER TABLE conversations ADD COLUMN forked_at_turn integer;
`,
} satisfies Migration;
