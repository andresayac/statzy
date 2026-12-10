import type { Migration } from './types.js';

export default {
  version: 53,
  sql: `
-- Database agents: programs a team runs in a network the platform cannot
-- reach, which call out to the platform for the queries of the connections
-- that go through them. Each is known by its token, kept as its hash.
CREATE TABLE db_agents (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  prefix text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  info jsonb NOT NULL DEFAULT '{}',
  UNIQUE (team_id, name)
);
ALTER TABLE connections ADD COLUMN agent_id uuid REFERENCES db_agents(id) ON DELETE RESTRICT;
-- Jobs on their way to an agent and back, when several processes share the
-- database: the job (it carries the credential) encrypted, until answered.
CREATE TABLE agent_jobs (
  id uuid PRIMARY KEY,
  agent_id uuid NOT NULL REFERENCES db_agents(id) ON DELETE CASCADE,
  job text NOT NULL,
  state text NOT NULL,
  answer text,
  created_at timestamptz NOT NULL DEFAULT now(),
  taken_at timestamptz
);
CREATE INDEX agent_jobs_agent ON agent_jobs (agent_id, state, created_at);
`,
} satisfies Migration;
