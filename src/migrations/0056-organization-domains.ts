import type { Migration } from './types.js';

export default {
  version: 56,
  sql: `
-- An organization's email domains, once it shows they are its own (a TXT
-- record, or an installation admin's word): single sign-on names only these.
-- One organization at most has a domain verified.
CREATE TABLE organization_domains (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  domain text NOT NULL,
  token text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  verified_by uuid REFERENCES users(id) ON DELETE SET NULL,
  method text CHECK (method IN ('dns', 'admin', 'earlier')),
  PRIMARY KEY (organization_id, domain)
);
CREATE UNIQUE INDEX organization_domains_verified ON organization_domains (domain) WHERE verified_at IS NOT NULL;
-- The domains single sign-on named before domains were verified stay its own.
INSERT INTO organization_domains (organization_id, domain, token, verified_at, method)
SELECT s.organization_id, d, md5(random()::text || d), now(), 'earlier'
  FROM organization_sso s, unnest(s.domains) AS d
ON CONFLICT DO NOTHING;
`,
} satisfies Migration;
