import type { Migration } from './types.js';

export default {
  version: 84,
  sql: `
-- An evaluation runs in a server process: beat_at says it is still going (after each question), so one whose
-- process stopped is closed when its team's evaluations are read, as stopped, instead of running for ever.
ALTER TABLE eval_runs ADD COLUMN beat_at timestamptz NOT NULL DEFAULT now();
-- It ended before every question was asked (an error, or its process stopped).
ALTER TABLE eval_runs ADD COLUMN stopped boolean NOT NULL DEFAULT false;
`,
} satisfies Migration;
