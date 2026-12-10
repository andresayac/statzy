import type { Migration } from './types.js';

export default {
  version: 3,
  sql: `ALTER TABLE users ADD COLUMN last_team_id uuid REFERENCES teams(id);`,
} satisfies Migration;
