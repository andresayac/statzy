import type { Migration } from './types.js';

export default {
  version: 39,
  sql: `
-- The datasets a dataset is built on ({{dataset:name}} in its SQL), by name:
-- those of its latest version on the dataset, and each version's own.
ALTER TABLE datasets ADD COLUMN IF NOT EXISTS bases text[] NOT NULL DEFAULT '{}';
ALTER TABLE dataset_versions ADD COLUMN IF NOT EXISTS bases text[] NOT NULL DEFAULT '{}';
`,
} satisfies Migration;
