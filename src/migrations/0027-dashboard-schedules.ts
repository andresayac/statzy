import type { Migration } from './types.js';

export default {
  version: 27,
  sql: `
-- A scheduled delivery may carry the dashboard itself, printed as a PDF on the server.
ALTER TABLE dashboard_schedules ADD COLUMN attach_pdf boolean NOT NULL DEFAULT false;
`,
} satisfies Migration;
