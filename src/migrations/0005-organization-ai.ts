import type { Migration } from './types.js';

export default {
  version: 5,
  sql: `
CREATE TABLE organization_ai (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  api_key_sealed text NOT NULL,
  key_hint text NOT NULL,
  model text NOT NULL,
  team_monthly_limit_usd double precision NOT NULL,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE teams ADD COLUMN ai_monthly_limit_usd double precision;

CREATE TABLE conversations (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id),
  user_id uuid NOT NULL REFERENCES users(id),
  dashboard_id uuid REFERENCES dashboards(id),
  title text NOT NULL DEFAULT '',
  model text NOT NULL,
  -- The last context message sent, so an unchanged one is not repeated.
  last_context text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_owner ON conversations (team_id, user_id, updated_at DESC);

-- The conversation exactly as sent to the model, in order. Never edited: the
-- model's reasoning stays valid only while earlier messages stay the same.
CREATE TABLE conversation_messages (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content text NOT NULL,
  turn integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, seq)
);

-- Dashboard drafts saved by the assistant, to mark what changed and undo it.
CREATE TABLE conversation_changes (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  turn integer NOT NULL,
  dashboard_id uuid NOT NULL REFERENCES dashboards(id),
  from_version integer NOT NULL,
  to_version integer NOT NULL,
  blocks text NOT NULL,
  undone boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversation_changes_turn ON conversation_changes (conversation_id, turn);

CREATE TABLE ai_usage (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  team_id uuid NOT NULL REFERENCES teams(id),
  user_id uuid REFERENCES users(id),
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  model text NOT NULL,
  input_tokens integer NOT NULL,
  output_tokens integer NOT NULL,
  cache_read_tokens integer NOT NULL,
  cache_write_tokens integer NOT NULL,
  cost_usd double precision NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_usage_team_time ON ai_usage (team_id, created_at);
`,
} satisfies Migration;
