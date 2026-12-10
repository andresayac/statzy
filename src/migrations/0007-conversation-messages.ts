import type { Migration } from './types.js';

export default {
  version: 7,
  sql: `
-- Turns that got no answer (an error, a refusal) left the person's message
-- and its context behind, and the API refuses a context message that no answer
-- follows. Turns are now stored only with their first answer; these are dropped.
DELETE FROM conversation_messages m
 WHERE NOT EXISTS (SELECT 1 FROM conversation_messages a
                    WHERE a.conversation_id = m.conversation_id AND a.turn = m.turn AND a.role = 'assistant');
-- The context those turns carried never reached the model: send it again.
UPDATE conversations SET last_context = NULL;
`,
} satisfies Migration;
