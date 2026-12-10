import type { Migration } from './types.js';

export default {
  version: 63,
  sql: `
-- Who has been told that a team used 80 % or all of a month's assistant
-- budget: once per level, month and limit, so a raised limit can warn again.
CREATE TABLE ai_budget_alerts (
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  month text NOT NULL,
  level integer NOT NULL CHECK (level IN (80, 100)),
  limit_usd double precision NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, month, level, limit_usd)
);
`,
} satisfies Migration;
