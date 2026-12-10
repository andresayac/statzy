import type { Migration } from './types.js';

export default {
  version: 15,
  sql: `
-- An archived dashboard leaves the lists and cannot change until it is restored; only then can it be deleted.
ALTER TABLE dashboards ADD COLUMN archived_at timestamptz;
ALTER TABLE dashboards ADD COLUMN archived_by uuid REFERENCES users(id) ON DELETE SET NULL;
`,
} satisfies Migration;
