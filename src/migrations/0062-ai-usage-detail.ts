import type { Migration } from './types.js';

export default {
  version: 62,
  sql: `
-- What each model call was: its model's row (kept when the model goes), how
-- long it took, why it stopped, and how many tokens its request held.
ALTER TABLE ai_usage ADD COLUMN model_id uuid;
ALTER TABLE ai_usage ADD COLUMN duration_ms integer;
ALTER TABLE ai_usage ADD COLUMN stop text;
ALTER TABLE ai_usage ADD COLUMN context_tokens integer;
-- What a conversation cost, and an organization's spending by month.
CREATE INDEX ai_usage_conversation ON ai_usage (conversation_id, created_at);
CREATE INDEX ai_usage_organization_time ON ai_usage (organization_id, created_at);
`,
} satisfies Migration;
