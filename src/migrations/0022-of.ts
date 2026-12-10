import type { Migration } from './types.js';

export default {
  version: 22,
  sql: `
-- Files that come with a guide (an Agent Skills folder: references, examples,
-- SQL), kept as text. The assistant reads the guide first and opens only the
-- file, or the section of a file, a question needs. Renaming a guide (an
-- UPDATE of its name) renames its files with it; deleting it deletes them.
CREATE TABLE team_guide_files (
  team_id uuid NOT NULL,
  guide_name text NOT NULL,
  path text NOT NULL,
  -- The file's first heading, kept so a guide's index needs no file bodies.
  title text NOT NULL DEFAULT '',
  body text NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, guide_name, path),
  FOREIGN KEY (team_id, guide_name) REFERENCES team_guides(team_id, name) ON UPDATE CASCADE ON DELETE CASCADE
);
`,
} satisfies Migration;
