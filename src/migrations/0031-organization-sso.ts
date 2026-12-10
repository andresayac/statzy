import type { Migration } from './types.js';

export default {
  version: 31,
  sql: `
-- Single sign-on: an organization's identity provider (OpenID Connect), for
-- the people of its email domains. rules give teams by the provider's groups.
CREATE TABLE organization_sso (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  issuer text NOT NULL,
  client_id text NOT NULL,
  client_secret text NOT NULL,
  label text NOT NULL,
  domains text[] NOT NULL,
  groups_claim text NOT NULL DEFAULT 'groups',
  rules jsonb NOT NULL DEFAULT '[]',
  required boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Sign-ins on their way to the provider and back, for ten minutes: kept by the
-- hash of their state, tied to the browser that started them.
CREATE TABLE sso_states (
  state_hash text PRIMARY KEY,
  browser_hash text NOT NULL,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  verifier text NOT NULL,
  nonce text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Who a person is at an organization's provider (its "sub"), once they signed in through it.
CREATE TABLE user_identities (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subject text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, subject),
  UNIQUE (organization_id, user_id)
);
-- A membership the provider's groups gave ('sso'): it follows them at each sign-in. Others are left as admins set them.
ALTER TABLE team_members ADD COLUMN managed_by text;
`,
} satisfies Migration;
