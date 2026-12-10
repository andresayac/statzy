import type { Migration } from './types.js';

export default {
  version: 58,
  sql: `
-- A personal token may last a while and then stop working by itself; null: until revoked.
ALTER TABLE api_tokens ADD COLUMN expires_at timestamptz;
`,
} satisfies Migration;
