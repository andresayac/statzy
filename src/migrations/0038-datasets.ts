import type { Migration } from './types.js';

export default {
  version: 38,
  sql: `
-- How long a dataset's results are served to dashboards before its query runs
-- again, as a team lead chose it: 0 never keeps them; null is the platform's
-- default (five minutes).
ALTER TABLE datasets ADD COLUMN cache_seconds integer CHECK (cache_seconds BETWEEN 0 AND 86400);
`,
} satisfies Migration;
