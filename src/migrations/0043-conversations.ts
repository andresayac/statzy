import type { Migration } from './types.js';

export default {
  version: 43,
  sql: `
-- The earlier investigations an analysis builds on ([{id, title, owner}]), and
-- where evidence carried from one came from: the investigation, its owner, the
-- evidence's id there and when it was read.
ALTER TABLE conversations ADD COLUMN crossed jsonb NOT NULL DEFAULT '[]';
ALTER TABLE conversation_evidence ADD COLUMN origin jsonb;
`,
} satisfies Migration;
