import type { Migration } from './types.js';

export default {
  version: 81,
  sql: `
-- What each column of a dataset means, by its name (workspace.ts): the notes a person wrote or accepted, and the ones
-- the assistant suggested and nobody has accepted yet. A new version of the query keeps them.
ALTER TABLE datasets ADD COLUMN column_notes jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE datasets ADD COLUMN suggested_notes jsonb NOT NULL DEFAULT '{}'::jsonb;
`,
} satisfies Migration;
