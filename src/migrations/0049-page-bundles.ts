import type { Migration } from './types.js';

export default {
  version: 49,
  sql: `
-- Pages made outside the platform: the files of a page (an HTML file, a folder
-- or a zip), kept as uploaded, the same files once per team. A dashboard draws
-- one by naming it in its document. Until a team lead allows it, a page runs
-- closed: only its own files, no other sites, no links out.
CREATE TABLE page_bundles (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  sha256 text NOT NULL,
  entry text NOT NULL,
  sites text[] NOT NULL DEFAULT '{}',
  size integer NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  UNIQUE (team_id, sha256)
);
CREATE TABLE page_bundle_files (
  bundle_id uuid NOT NULL REFERENCES page_bundles(id) ON DELETE CASCADE,
  path text NOT NULL,
  content bytea NOT NULL,
  PRIMARY KEY (bundle_id, path)
);
`,
} satisfies Migration;
