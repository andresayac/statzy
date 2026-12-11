import type { Migration } from './types.js';

export default {
  version: 97,
  sql: `
-- The addresses whose people stopped receiving a delivery with their link: nobody else adds them back to it.
ALTER TABLE dashboard_schedules ADD COLUMN stopped_by text[] NOT NULL DEFAULT '{}';
`,
} satisfies Migration;
