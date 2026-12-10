import type { Migration } from './types.js';

export default {
  version: 60,
  sql: `
-- An organization's limits on how long its people stay signed in: hours a
-- session may go unused (NULL: a week), and days a personal token of its teams
-- may last at most (NULL: as long as its owner chooses, or until revoked).
ALTER TABLE organizations ADD COLUMN session_idle_hours integer;
ALTER TABLE organizations ADD COLUMN token_max_days integer;
`,
} satisfies Migration;
