import type { Migration } from './types.js';

export default {
  version: 10,
  sql: `
-- A team lead checked the dataset's rules: the assistant prefers it. Changing its query removes it.
ALTER TABLE datasets ADD COLUMN certified_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE datasets ADD COLUMN certified_at timestamptz;
`,
} satisfies Migration;
