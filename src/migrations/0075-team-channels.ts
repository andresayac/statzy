import type { Migration } from './types.js';

export default {
  version: 75,
  sql: `
-- Whether an organization lets its teams post outside the platform (Slack,
-- Teams, a webhook). Off until an organization admin turns it on.
ALTER TABLE organizations ADD COLUMN channels_allowed boolean NOT NULL DEFAULT false;

-- A team's channels: where its deliveries and alerts are posted besides email.
-- The address (and a webhook's signing key) is sealed: it is a credential.
CREATE TABLE team_channels (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  kind text NOT NULL CHECK (kind IN ('slack', 'teams', 'webhook')),
  host text NOT NULL,
  secret text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_ok_at timestamptz,
  last_error text
);
CREATE UNIQUE INDEX team_channels_name ON team_channels (team_id, lower(name));

-- The channels a delivery or an alert is posted to.
CREATE TABLE dashboard_schedule_channels (
  schedule_id uuid NOT NULL REFERENCES dashboard_schedules(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES team_channels(id) ON DELETE CASCADE,
  PRIMARY KEY (schedule_id, channel_id)
);
`,
} satisfies Migration;
