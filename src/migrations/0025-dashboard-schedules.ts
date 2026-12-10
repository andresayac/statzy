import type { Migration } from './types.js';

export default {
  version: 25,
  sql: `
-- Scheduled delivery: a dashboard's published version by email, on a schedule
-- in the team's time zone, with relative filters ("last 7 days"). It reads the
-- data as the person who scheduled it and goes to members of the team who can
-- see that version. next_run_at is claimed by one server process at a time.
CREATE TABLE dashboard_schedules (
  id uuid PRIMARY KEY,
  dashboard_id uuid NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  frequency text NOT NULL CHECK (frequency IN ('daily', 'weekdays', 'weekly', 'monthly')),
  weekday smallint CHECK (weekday BETWEEN 1 AND 7),
  month_day smallint CHECK (month_day BETWEEN 1 AND 28),
  hour smallint NOT NULL CHECK (hour BETWEEN 0 AND 23),
  filters jsonb NOT NULL DEFAULT '{}',
  attach_csv boolean NOT NULL DEFAULT false,
  paused boolean NOT NULL DEFAULT false,
  next_run_at timestamptz NOT NULL,
  last_run_at timestamptz,
  last_status text CHECK (last_status IN ('sent', 'failed')),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dashboard_schedules_due ON dashboard_schedules (next_run_at) WHERE NOT paused;
CREATE INDEX dashboard_schedules_dashboard ON dashboard_schedules (dashboard_id);
CREATE TABLE dashboard_schedule_recipients (
  schedule_id uuid NOT NULL REFERENCES dashboard_schedules(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (schedule_id, user_id)
);
`,
} satisfies Migration;
