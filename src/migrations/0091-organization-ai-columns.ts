import type { Migration } from './types.js';

export default {
  version: 91,
  sql: `
-- 0061 moved the organization's key, model and prices to ai_providers and ai_models and emptied these columns, to go
-- in a later release: what organization_ai keeps is the teams' monthly limit and who set it.
ALTER TABLE organization_ai
  DROP COLUMN api_key_sealed,
  DROP COLUMN key_hint,
  DROP COLUMN model,
  DROP COLUMN provider,
  DROP COLUMN base_url,
  DROP COLUMN price_input,
  DROP COLUMN price_output;
`,
} satisfies Migration;
