import type { Migration } from './types.js';

export default {
  version: 89,
  sql: `
-- A team's calendar: what happened on a day (a launch, an incident, a campaign, a holiday, a note), or over some
-- days, drawn on time charts for the team's members and read by the assistant before it explains a change.
CREATE TABLE team_events (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  day date NOT NULL,
  end_day date,
  label text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('launch', 'incident', 'campaign', 'holiday', 'note')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_day IS NULL OR end_day >= day)
);
CREATE INDEX team_events_day ON team_events (team_id, day);
CREATE INDEX team_events_created_by ON team_events (created_by) WHERE created_by IS NOT NULL;
`,
} satisfies Migration;
