import type { Migration } from './types.js';

export default {
  version: 50,
  sql: `
-- A delivery's data can go in a format a plugin adds (xlsx) instead of CSV.
-- NULL is CSV; a format whose plugin is gone is sent as CSV.
ALTER TABLE dashboard_schedules ADD COLUMN data_format text;
`,
} satisfies Migration;
