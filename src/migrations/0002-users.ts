import type { Migration } from './types.js';

export default {
  version: 2,
  sql: `
ALTER TABLE users ADD COLUMN password_hash text;

CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL UNIQUE,
  active_team_id uuid REFERENCES teams(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE areas (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id),
  slug text NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, slug)
);

CREATE TABLE area_members (
  area_id uuid NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  PRIMARY KEY (area_id, user_id)
);

CREATE TABLE dashboards (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id),
  area_id uuid REFERENCES areas(id),
  slug text NOT NULL,
  title text NOT NULL,
  owner_id uuid NOT NULL REFERENCES users(id),
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'team')),
  draft_version integer NOT NULL,
  published_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, slug)
);

CREATE TABLE dashboard_versions (
  dashboard_id uuid NOT NULL REFERENCES dashboards(id),
  version integer NOT NULL,
  doc jsonb NOT NULL,
  author_id uuid REFERENCES users(id),
  source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (dashboard_id, version)
);

CREATE TABLE team_plugins (
  team_id uuid NOT NULL REFERENCES teams(id),
  plugin text NOT NULL,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, plugin)
);
`,
} satisfies Migration;
