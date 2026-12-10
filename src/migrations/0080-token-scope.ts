import type { Migration } from './types.js';

export default {
  version: 80,
  sql: `
-- What a personal token opens: the assistant's MCP endpoint, or the read API for scripts and spreadsheets
-- (/api/v1). One never opens the other. Tokens made before were for MCP.
ALTER TABLE api_tokens ADD COLUMN scope text NOT NULL DEFAULT 'mcp' CHECK (scope IN ('mcp', 'api'));
`,
} satisfies Migration;
