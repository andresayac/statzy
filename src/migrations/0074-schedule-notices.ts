import type { Migration } from './types.js';

export default {
  version: 74,
  sql: `
-- Runs that failed in a row, and the state its author was last told of
-- (paused or failing), so a delivery or a scheduled question that stops or
-- keeps failing is told once per change, not at every run.
ALTER TABLE dashboard_schedules ADD COLUMN failures integer NOT NULL DEFAULT 0;
ALTER TABLE dashboard_schedules ADD COLUMN noticed text CHECK (noticed IN ('paused', 'failing'));
ALTER TABLE analysis_schedules ADD COLUMN failures integer NOT NULL DEFAULT 0;
ALTER TABLE analysis_schedules ADD COLUMN noticed text CHECK (noticed IN ('paused', 'failing'));
`,
} satisfies Migration;
