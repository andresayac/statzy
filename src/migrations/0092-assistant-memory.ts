import type { Migration } from './types.js';

export default {
  version: 92,
  sql: `
-- What a person asked the assistant to keep in mind about them, in their words: sent with each of their
-- conversations in the team. Written by them (or added from a proposal they confirmed), never by the assistant alone.
CREATE TABLE assistant_notes (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  text text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, team_id)
);
CREATE INDEX assistant_notes_team ON assistant_notes (team_id);

-- A rule of the team's data the assistant proposed in a conversation and the person asking confirmed: it waits for a
-- lead, who adds it to a guide (as it is or changed) or rejects it.
CREATE TABLE guide_suggestions (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  guide text,
  text text NOT NULL,
  why text,
  suggested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  added_to text,
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz
);
CREATE INDEX guide_suggestions_team ON guide_suggestions (team_id, status, created_at DESC);
CREATE INDEX guide_suggestions_suggested_by ON guide_suggestions (suggested_by) WHERE suggested_by IS NOT NULL;
CREATE INDEX guide_suggestions_conversation ON guide_suggestions (conversation_id) WHERE conversation_id IS NOT NULL;
CREATE INDEX guide_suggestions_decided_by ON guide_suggestions (decided_by) WHERE decided_by IS NOT NULL;
`,
} satisfies Migration;
