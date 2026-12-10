import type { Migration } from './types.js';

export default {
  version: 73,
  sql: `
-- "Send it to me": a delivery whose only recipient is the person who made it,
-- which anyone who sees the published dashboard may make. It reads the data
-- as them, like any delivery, and stops when they no longer see it.
ALTER TABLE dashboard_schedules ADD COLUMN personal boolean NOT NULL DEFAULT false;
CREATE INDEX dashboard_schedules_personal ON dashboard_schedules (created_by) WHERE personal;
`,
} satisfies Migration;
