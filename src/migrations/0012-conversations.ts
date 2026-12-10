import type { Migration } from './types.js';

export default {
  version: 12,
  sql: `
-- create: a conversation that started in the creation wizard and goes on next to its draft.
ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_mode_check;
ALTER TABLE conversations ADD CONSTRAINT conversations_mode_check CHECK (mode IN ('build', 'analysis', 'create'));

-- Files a person attached to a message (a report to rebuild): images and PDFs as base64, tables as text.
-- Messages keep only a reference, so the conversation stays small to read.
CREATE TABLE conversation_files (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  name text NOT NULL,
  media_type text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('image', 'pdf', 'text')),
  size integer NOT NULL,
  data text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, id)
);
`,
} satisfies Migration;
