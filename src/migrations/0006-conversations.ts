import type { Migration } from './types.js';

export default {
  version: 6,
  sql: `
-- Notes for the assistant (such as "the person undid your changes") wait here
-- and go with the person's next message: the API only accepts a system
-- message right after a person's message.
ALTER TABLE conversations ADD COLUMN pending_note text;

-- Undo notes stored right after an answer made every later request fail.
-- They are dropped; the next context message gives the current draft anyway.
DELETE FROM conversation_messages m
 WHERE m.role = 'system'
   AND (SELECT p.role FROM conversation_messages p
         WHERE p.conversation_id = m.conversation_id AND p.seq < m.seq
         ORDER BY p.seq DESC LIMIT 1) = 'assistant';
`,
} satisfies Migration;
