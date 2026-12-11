import type { Migration } from './types.js';

export default {
  version: 90,
  sql: `
-- A reference question a lead verified: the figures its answer must give again, each with its name, value and the
-- tolerance it is compared within (a share of the value, in percent), read from the evidence the answer cites.
ALTER TABLE conversations
  ADD COLUMN expected_figures jsonb,
  ADD COLUMN expected_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN expected_at timestamptz;
CREATE INDEX conversations_expected_by ON conversations (expected_by) WHERE expected_by IS NOT NULL;
-- Each answer of an evaluation against those figures, by arithmetic: the same, different, or no answer to compare.
ALTER TABLE eval_results
  ADD COLUMN verdict text CHECK (verdict IN ('same', 'differs', 'failed')),
  ADD COLUMN compared jsonb;
-- Why an evaluation ran: to try a model, or to check the answers after the team's guides changed.
ALTER TABLE eval_runs ADD COLUMN reason text NOT NULL DEFAULT 'model' CHECK (reason IN ('model', 'guide'));
`,
} satisfies Migration;
