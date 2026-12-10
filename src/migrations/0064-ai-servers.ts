import type { Migration } from './types.js';

export default {
  version: 64,
  sql: `
-- What an OpenAI-compatible server takes (src/shared/ai.ts SERVER_KINDS).
ALTER TABLE ai_providers ADD COLUMN server text NOT NULL DEFAULT 'standard';
-- The most output tokens a model gives, when the admin says; NULL: the assistant's own limit.
ALTER TABLE ai_models ADD COLUMN max_output_tokens integer;
-- The last test of the model: each check, whether it passed, and when.
ALTER TABLE ai_models ADD COLUMN probe jsonb;
ALTER TABLE ai_models ADD COLUMN probed_at timestamptz;
`,
} satisfies Migration;
