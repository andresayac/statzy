import type { Migration } from './types.js';

export default {
  version: 9,
  sql: `
-- Guides the team's leads write for the assistant (Agent Skills format).
CREATE TABLE team_guides (
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL,
  body text NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, name)
);
`,
} satisfies Migration;
