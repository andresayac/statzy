import type { Migration } from './types.js';

export default {
  version: 45,
  sql: `
-- Calls of an application's action tools the assistant proposed: they run
-- only when the person confirms them, with the arguments shown, within an
-- hour, and for the version of the tool proposed.
CREATE TABLE app_actions (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  turn integer NOT NULL,
  tool_use_id text NOT NULL,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  app_id uuid REFERENCES apps(id) ON DELETE SET NULL,
  app text NOT NULL,
  tool text NOT NULL,
  title text,
  tool_hash text NOT NULL,
  args jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'rejected')),
  result text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz
);
CREATE INDEX app_actions_conversation ON app_actions (conversation_id);

-- Action tools were never run; now the assistant proposes them. A lead
-- decides again about each one, knowing that.
UPDATE app_tools SET approved_hash = NULL WHERE class = 'action';
`,
} satisfies Migration;
