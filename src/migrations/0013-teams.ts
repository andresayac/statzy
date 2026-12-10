import type { Migration } from './types.js';

export default {
  version: 13,
  sql: `
-- The currency of a team's money figures (ISO 4217); null: the installation's.
ALTER TABLE teams ADD COLUMN currency text;
`,
} satisfies Migration;
