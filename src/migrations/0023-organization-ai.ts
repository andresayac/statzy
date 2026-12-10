import type { Migration } from './types.js';

export default {
  version: 23,
  sql: `
-- The assistant's provider: Claude through Anthropic's API (as before), or a
-- model behind an OpenAI-compatible API (OpenAI, Gemini, Mistral, a local
-- server…) at base_url. Its prices, in US dollars per million tokens, count
-- what each team spends; without them the highest known price is counted.
ALTER TABLE organization_ai ADD COLUMN provider text NOT NULL DEFAULT 'anthropic' CHECK (provider IN ('anthropic', 'openai'));
ALTER TABLE organization_ai ADD COLUMN base_url text;
ALTER TABLE organization_ai ADD COLUMN price_input double precision;
ALTER TABLE organization_ai ADD COLUMN price_output double precision;
`,
} satisfies Migration;
