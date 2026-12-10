import type { Migration } from './types.js';

export default {
  version: 37,
  sql: `
-- An investigation (an analysis conversation) its owner shares with the team:
-- the members read it, with its evidence, and cannot write in it. A team lead
-- may mark a shared one as a reference question, offered to start from.
ALTER TABLE conversations ADD COLUMN shared_at timestamptz;
ALTER TABLE conversations ADD COLUMN reference_at timestamptz;
ALTER TABLE conversations ADD COLUMN reference_by uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX conversations_shared ON conversations (team_id, shared_at DESC) WHERE shared_at IS NOT NULL;
-- What people who read an answer thought of it: useful or not, and why.
CREATE TABLE answer_ratings (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  turn integer NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating smallint NOT NULL CHECK (rating IN (-1, 1)),
  note text,
  rated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, turn, user_id)
);
-- A scheduled question may share each answer with the team, so everyone it goes to can open it.
ALTER TABLE analysis_schedules ADD COLUMN share boolean NOT NULL DEFAULT false;
`,
} satisfies Migration;
