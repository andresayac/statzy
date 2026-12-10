import type { Migration } from './types.js';

export default {
  version: 18,
  sql: `
-- Indexes for the reads the platform actually makes. Connection health and
-- dataset activity read the query log by connection and by dataset; the old
-- (team, time) index served no query.
CREATE INDEX query_log_connection_created ON query_log (connection_id, created_at DESC);
CREATE INDEX query_log_dataset ON query_log (dataset_id) WHERE dataset_id IS NOT NULL;
DROP INDEX IF EXISTS query_log_team_created;
CREATE INDEX query_log_created ON query_log (created_at);
-- Every request reads the person's teams; a new password closes their sessions.
CREATE INDEX team_members_user ON team_members (user_id);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expires ON sessions (expires_at);
CREATE INDEX api_tokens_user ON api_tokens (user_id);
`,
} satisfies Migration;
