import type { Migration } from './types.js';

export default {
  version: 32,
  sql: `
-- A team's own components (pt-x-…), written when no plugin's fits: each version
-- with its manifest (spec: what it is, its attributes, an example and sample
-- data to preview it) and its code. Drafts may use a version still pending; a
-- published dashboard draws the approved one, once a team lead approved it.
CREATE TABLE team_components (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  tag text NOT NULL,
  version integer NOT NULL,
  spec jsonb NOT NULL,
  code text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'replaced')),
  proposed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  proposed_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_note text,
  UNIQUE (team_id, tag, version)
);
CREATE INDEX team_components_team ON team_components (team_id, tag);
`,
} satisfies Migration;
