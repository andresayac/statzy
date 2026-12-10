import type { Migration } from './types.js';

export default {
  version: 35,
  sql: `
-- Scheduled investigations: a question for the analysis assistant, asked again
-- on a schedule as the person who set it, whose answer goes by email to members
-- of the team; with alert_when, only when the assistant finds that it holds.
-- Each run is a conversation of that person's (last_conversation_id: the latest).
CREATE TABLE analysis_schedules (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question text NOT NULL,
  alert_when text,
  language text NOT NULL DEFAULT 'en',
  frequency text NOT NULL CHECK (frequency IN ('daily', 'weekdays', 'weekly', 'monthly')),
  weekday smallint CHECK (weekday BETWEEN 1 AND 7),
  month_day smallint CHECK (month_day BETWEEN 1 AND 28),
  hour smallint NOT NULL CHECK (hour BETWEEN 0 AND 23),
  paused boolean NOT NULL DEFAULT false,
  next_run_at timestamptz NOT NULL,
  last_run_at timestamptz,
  last_status text CHECK (last_status IN ('sent', 'quiet', 'failed')),
  last_error text,
  last_conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX analysis_schedules_due ON analysis_schedules (next_run_at) WHERE NOT paused;
CREATE INDEX analysis_schedules_team ON analysis_schedules (team_id, created_by);
-- Who gets the answers, each with the key of their link to stop receiving them.
CREATE TABLE analysis_schedule_recipients (
  schedule_id uuid NOT NULL REFERENCES analysis_schedules(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  PRIMARY KEY (schedule_id, user_id)
);
`,
} satisfies Migration;
