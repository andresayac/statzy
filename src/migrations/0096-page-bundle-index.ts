import type { Migration } from './types.js';

export default {
  version: 96,
  sql: `
-- The versions that draw a page's files, found without reading every version's document: housekeeping looks for
-- page files no version draws any more every hour, and the team's settings for the pages waiting for a lead.
CREATE INDEX dashboard_versions_page_bundle ON dashboard_versions ((doc->'page'->>'bundle')) WHERE (doc->'page'->>'bundle') IS NOT NULL;
`,
} satisfies Migration;
