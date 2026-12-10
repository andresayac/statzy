import type { Migration } from './types.js';

export default {
  version: 21,
  sql: `
-- More state that every server process on one PostgreSQL server shares. The
-- embedded database belongs to one process, which keeps both in memory instead.

-- Dashboard data: the rows of a data source, per team, dataset version and
-- parameters (key_hash: the SHA-256 of that key), compressed. Served by every
-- process until expires_at, counted from when the rows were fetched; a refresh
-- replaces the row for all of them.
CREATE TABLE dataset_results (
  key_hash text PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  fetched_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  bytes integer NOT NULL,
  payload bytea NOT NULL
);
CREATE INDEX dataset_results_expires ON dataset_results (expires_at);

-- Queries running on a connection, on any process: one row per slot (as many
-- as the connection runs at once), taken by a query until it ends. A lease
-- lasts as long as its query can run, plus a margin, so the slot of a process
-- that stopped frees itself.
CREATE TABLE query_slots (
  connection_id uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  slot integer NOT NULL,
  lease_id uuid NOT NULL,
  holder text NOT NULL,
  taken_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (connection_id, slot)
);
`,
} satisfies Migration;
