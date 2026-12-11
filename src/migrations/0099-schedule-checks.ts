import type { Migration } from './types.js';

export default {
  version: 99,
  sql: `
-- Each check of an alert, for the strip of its latest checks: when, and whether its condition held (null: it could
-- not be checked). The latest 60 of each alert are kept.
CREATE TABLE schedule_checks (
  schedule_id uuid NOT NULL REFERENCES dashboard_schedules(id) ON DELETE CASCADE,
  checked_at timestamptz NOT NULL DEFAULT now(),
  holds boolean
);
CREATE INDEX schedule_checks_schedule ON schedule_checks (schedule_id, checked_at DESC);
`,
} satisfies Migration;
