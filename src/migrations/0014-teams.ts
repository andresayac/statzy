import type { Migration } from './types.js';

export default {
  version: 14,
  sql: `
-- Where a team works: its "today" (IANA time zone) and how its numbers and dates read (locale); null: the installation's.
ALTER TABLE teams ADD COLUMN time_zone text;
ALTER TABLE teams ADD COLUMN locale text;
`,
} satisfies Migration;
