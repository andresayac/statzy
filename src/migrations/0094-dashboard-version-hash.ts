import type { Migration } from './types.js';

export default {
  version: 94,
  sql: `
-- A fingerprint of each version's page, so whether a draft is the published page again is told without reading
-- either page (jsonb prints equal documents the same way).
ALTER TABLE dashboard_versions ADD COLUMN doc_hash text GENERATED ALWAYS AS (md5(doc::text)) STORED;
`,
} satisfies Migration;
