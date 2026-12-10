import type { Migration } from './types.js';

export default {
  version: 70,
  sql: `
-- Work done in the background, one row per run (src/jobs.ts): claimed by one
-- process at a time, kept alive by a heartbeat, retried after a wait, and kept
-- for 30 days as the history of what ran and how it went.
CREATE TABLE jobs (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  subject_id uuid,
  team_id uuid REFERENCES teams(id) ON DELETE CASCADE,
  -- A second enqueue with the same key does nothing (one run per schedule and time).
  dedupe_key text UNIQUE,
  payload jsonb NOT NULL DEFAULT '{}',
  run_after timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed', 'dead')),
  attempt integer NOT NULL DEFAULT 0,
  locked_by text,
  heartbeat_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  outcome jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_due ON jobs (kind, run_after) WHERE state = 'queued';
CREATE INDEX jobs_subject ON jobs (kind, subject_id, created_at DESC);
`,
} satisfies Migration;
