import type { Migration } from './types.js';

export default {
  version: 68,
  sql: `
-- Stop asked for a running turn from another server process: the process that runs it sees it with its heartbeat.
ALTER TABLE running_turns ADD COLUMN stop_requested_at timestamptz;
`,
} satisfies Migration;
