import type { Migration } from './types.js';

export default {
  version: 76,
  sql: `
-- A delivery that starts with what changed, in words, written by the assistant
-- from its figures (src/schedules/summary.ts).
ALTER TABLE dashboard_schedules ADD COLUMN summary boolean NOT NULL DEFAULT false;
`,
} satisfies Migration;
