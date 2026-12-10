import type { Migration } from './types.js';

export default {
  version: 67,
  sql: `
-- Each turn of a conversation as it went, also one that kept no message: when
-- it started and ended, how it ended, the notices and the error it showed, the
-- selection it was asked about, the model that answered and what it cost. A
-- turn asked again (after one that kept nothing) is another attempt.
CREATE TABLE conversation_turns (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  turn integer NOT NULL,
  attempt integer NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  -- done, error, or the notice that ended it: stopped, limit, refusal, max_steps, budget, turn_budget, truncated, context_full.
  outcome text,
  notices jsonb NOT NULL DEFAULT '[]',
  error jsonb,
  about text,
  model text,
  usd double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, turn, attempt)
);
`,
} satisfies Migration;
