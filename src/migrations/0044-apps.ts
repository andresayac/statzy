import type { Migration } from './types.js';

export default {
  version: 44,
  sql: `
-- The team's other applications (a CRM, a ticketing tool) the assistant may
-- read, through their MCP servers: the address, and a header to send with its
-- value encrypted with the server's key.
CREATE TABLE apps (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  url text NOT NULL,
  header_name text,
  secret text,
  timeout_ms integer NOT NULL DEFAULT 30000,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz,
  UNIQUE (team_id, name),
  CHECK ((header_name IS NULL) = (secret IS NULL))
);

-- Each tool an application's server offers, as it was last read, and what a
-- lead decided about it: read, sensitive, action (not run yet) or blocked. A
-- decision holds for the version it was made on (approved_hash): a tool that
-- changes stays off until a lead looks at it again.
CREATE TABLE app_tools (
  id uuid PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name text NOT NULL,
  title text,
  description text NOT NULL DEFAULT '',
  input_schema jsonb NOT NULL,
  annotations jsonb,
  hash text NOT NULL,
  class text CHECK (class IN ('read', 'sensitive', 'action', 'blocked')),
  approved_hash text,
  approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  max_per_turn integer NOT NULL DEFAULT 5,
  max_per_day integer NOT NULL DEFAULT 200,
  UNIQUE (app_id, name)
);

-- Every call the assistant made to an application's tool: who, from which
-- conversation, how it went and how much came back. The arguments of a
-- sensitive tool are not kept.
CREATE TABLE app_calls (
  id bigserial PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  app_id uuid REFERENCES apps(id) ON DELETE SET NULL,
  app text NOT NULL,
  tool text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  duration_ms integer NOT NULL DEFAULT 0,
  outcome text NOT NULL CHECK (outcome IN ('ok', 'error', 'timeout', 'unreachable', 'refused')),
  error text,
  bytes integer NOT NULL DEFAULT 0,
  args jsonb
);
CREATE INDEX app_calls_team ON app_calls (team_id, created_at DESC);
CREATE INDEX app_calls_tool ON app_calls (app_id, tool, created_at);

-- A conversation that read a sensitive tool is not shared with the team.
ALTER TABLE conversations ADD COLUMN sensitive_at timestamptz;
`,
} satisfies Migration;
