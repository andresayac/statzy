import type { Migration } from './types.js';

export default {
  version: 33,
  sql: `
-- Alerts: a delivery with a condition on the dashboard's figures (a threshold,
-- or two figures that should match) is sent only when the condition starts to
-- hold, and as chosen while it holds and when it stops. alert_state is what the
-- last check found (null: not checked yet), alert_since when that began, and
-- alert_check the figures it read. An alert may be checked every hour.
ALTER TABLE dashboard_schedules ADD COLUMN condition jsonb;
ALTER TABLE dashboard_schedules ADD COLUMN alert_state text CHECK (alert_state IN ('ok', 'firing'));
ALTER TABLE dashboard_schedules ADD COLUMN alert_since timestamptz;
ALTER TABLE dashboard_schedules ADD COLUMN alert_check jsonb;
ALTER TABLE dashboard_schedules ADD COLUMN alert_sent_at timestamptz;
ALTER TABLE dashboard_schedules DROP CONSTRAINT dashboard_schedules_frequency_check;
ALTER TABLE dashboard_schedules ADD CONSTRAINT dashboard_schedules_frequency_check
  CHECK (frequency IN ('hourly', 'daily', 'weekdays', 'weekly', 'monthly'));
-- A check that sent nothing.
ALTER TABLE dashboard_schedules DROP CONSTRAINT dashboard_schedules_last_status_check;
ALTER TABLE dashboard_schedules ADD CONSTRAINT dashboard_schedules_last_status_check CHECK (last_status IN ('sent', 'failed', 'checked'));
`,
} satisfies Migration;
