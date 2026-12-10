import type { Migration } from './types.js';

export default {
  version: 55,
  sql: `
-- Single sign-on with SAML 2.0 besides OpenID Connect. A SAML provider keeps
-- its entity id in issuer, the address people sign in at (HTTP-Redirect) and
-- the certificates it signs with; client_id and client_secret stay empty.
-- metadata_url is where its metadata was read from, when it was.
ALTER TABLE organization_sso ADD COLUMN protocol text NOT NULL DEFAULT 'oidc';
ALTER TABLE organization_sso ADD COLUMN saml_sso_url text NOT NULL DEFAULT '';
ALTER TABLE organization_sso ADD COLUMN saml_certificates text[] NOT NULL DEFAULT '{}';
ALTER TABLE organization_sso ADD COLUMN saml_metadata_url text NOT NULL DEFAULT '';
-- A SAML provider's answer, posted from its own site, waits here until the
-- browser that started the sign-in comes with its cookie, a moment later.
ALTER TABLE sso_states ADD COLUMN response text;
`,
} satisfies Migration;
