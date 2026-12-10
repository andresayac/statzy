import type { Migration } from './types.js';

export default {
  version: 69,
  sql: `
-- A team's reference questions asked again with one model, to see how it does:
-- each answer checked without a second model (it answered, cited its evidence,
-- had no error, kept to its budget) and how many of the reference's figures it found.
CREATE TABLE eval_runs (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  started_by uuid REFERENCES users(id) ON DELETE SET NULL,
  model_id uuid,
  model text NOT NULL,
  label text NOT NULL,
  repeats integer NOT NULL,
  cases integer NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  passed integer NOT NULL DEFAULT 0,
  usd double precision NOT NULL DEFAULT 0
);
CREATE INDEX eval_runs_team ON eval_runs (team_id, started_at DESC);

CREATE TABLE eval_results (
  run_id uuid NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE,
  case_id uuid NOT NULL,
  question text NOT NULL,
  attempt integer NOT NULL,
  passed boolean NOT NULL,
  checks jsonb NOT NULL,
  figures double precision,
  usd double precision NOT NULL,
  steps integer NOT NULL,
  seconds double precision NOT NULL,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  PRIMARY KEY (run_id, case_id, attempt)
);

-- The conversations of an evaluation stay out of their person's list.
ALTER TABLE conversations ADD COLUMN eval_run uuid REFERENCES eval_runs(id) ON DELETE SET NULL;
`,
} satisfies Migration;
