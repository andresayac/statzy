import type { Migration } from './types.js';

export default {
  version: 4,
  sql: `
ALTER TABLE users ADD COLUMN is_admin boolean NOT NULL DEFAULT false;

CREATE TABLE organization_admins (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);

CREATE TABLE invitations (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  email text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('team', 'organization')),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  team_id uuid REFERENCES teams(id),
  role text CHECK (role IN ('lead', 'editor', 'viewer')),
  invited_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  CHECK ((kind = 'team') = (team_id IS NOT NULL AND role IS NOT NULL))
);
CREATE INDEX invitations_team ON invitations (team_id) WHERE team_id IS NOT NULL;
CREATE INDEX invitations_org ON invitations (organization_id);

CREATE TABLE password_resets (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
`,
} satisfies Migration;
