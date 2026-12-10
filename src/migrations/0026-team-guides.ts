import type { Migration } from './types.js';

export default {
  version: 26,
  sql: `
-- Files a lead removed from a guide, by path: importing the folder again
-- (replacing the guide) leaves them out, so pruning a guide sticks. A lead can
-- let them come back.
ALTER TABLE team_guides ADD COLUMN removed_files text[] NOT NULL DEFAULT '{}';
`,
} satisfies Migration;
