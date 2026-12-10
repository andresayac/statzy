import type { Migration } from './types.js';

export default {
  version: 40,
  sql: `
-- A published dashboard its owner or a team lead offers as a starting point
-- for new ones, with what it is good for: the team's template gallery.
ALTER TABLE dashboards ADD COLUMN template_note text;
ALTER TABLE dashboards ADD COLUMN template_at timestamptz;
ALTER TABLE dashboards ADD COLUMN template_by uuid REFERENCES users(id) ON DELETE SET NULL;
`,
} satisfies Migration;
