import type { Migration } from './types.js';

export default {
  version: 85,
  sql: `
-- Deleting a conversation (its person, or the retention sweep) sets these keys to null: without an index
-- PostgreSQL reads the whole table once for every conversation deleted. Most rows hold no conversation.
CREATE INDEX conversations_forked_from ON conversations (forked_from) WHERE forked_from IS NOT NULL;
CREATE INDEX app_calls_conversation ON app_calls (conversation_id) WHERE conversation_id IS NOT NULL;
CREATE INDEX eval_results_conversation ON eval_results (conversation_id) WHERE conversation_id IS NOT NULL;
CREATE INDEX analysis_schedules_last_conversation ON analysis_schedules (last_conversation_id) WHERE last_conversation_id IS NOT NULL;
`,
} satisfies Migration;
