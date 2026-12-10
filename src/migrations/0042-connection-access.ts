import type { Migration } from './types.js';

export default {
  version: 42,
  sql: `
-- How the members of an area query a connection: as a database user of their
-- own ('own', its password encrypted with the server's key), whose privileges
-- and row policies the database enforces, or not at all ('none'). Areas without
-- a row use the team's credential.
CREATE TABLE connection_access (
  id uuid PRIMARY KEY,
  connection_id uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  area_id uuid NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
  access text NOT NULL CHECK (access IN ('own', 'none')),
  username text,
  secret text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, area_id),
  CHECK ((access = 'own') = (username IS NOT NULL AND secret IS NOT NULL))
);
`,
} satisfies Migration;
