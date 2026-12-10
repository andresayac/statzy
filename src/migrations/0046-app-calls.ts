import type { Migration } from './types.js';

export default {
  version: 46,
  sql: `
-- What made a call to an application's tool: the assistant reading, an action
-- a person confirmed, or a dataset that reads the tool as a table (a dashboard).
ALTER TABLE app_calls ADD COLUMN source text NOT NULL DEFAULT 'assistant' CHECK (source IN ('assistant', 'action', 'dataset'));
UPDATE app_calls c SET source = 'action' FROM app_actions a
 WHERE a.app_id = c.app_id AND a.tool = c.tool AND a.conversation_id = c.conversation_id AND a.decided_at IS NOT NULL
   AND c.created_at BETWEEN a.decided_at AND a.decided_at + interval '3 minutes';
`,
} satisfies Migration;
