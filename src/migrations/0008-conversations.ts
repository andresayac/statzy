import type { Migration } from './types.js';

export default {
  version: 8,
  sql: `
-- build: the assistant that changes dashboards. analysis: the one that investigates the data, read-only.
ALTER TABLE conversations ADD COLUMN mode text NOT NULL DEFAULT 'build' CHECK (mode IN ('build', 'analysis'));

-- Query results an analysis cites (E1, E2…), kept to show them and draw the answer's charts.
CREATE TABLE conversation_evidence (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  id text NOT NULL,
  turn integer NOT NULL,
  tool text NOT NULL,
  input text NOT NULL,
  columns text NOT NULL,
  rows text NOT NULL,
  truncated boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, id)
);
`,
} satisfies Migration;
