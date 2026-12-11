import type { Migration } from './types.js';

export default {
  version: 100,
  sql: `
-- Applications that registered themselves to connect people's accounts to the MCP endpoint (OAuth dynamic client
-- registration): public clients, without a secret, each with the addresses it may be sent back to. One nobody used
-- for 90 days goes.
CREATE TABLE oauth_clients (
  id text PRIMARY KEY,
  name text NOT NULL,
  redirect_uris text[] NOT NULL,
  client_uri text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

-- A request to connect, between the authorization endpoint and the person's answer on the consent page: ten minutes.
CREATE TABLE oauth_requests (
  id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  state text,
  code_challenge text NOT NULL,
  scope text,
  resource text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX oauth_requests_client ON oauth_requests (client_id);

-- A person's permission for an application to act as them in one team. Its refresh token is kept as a hash and
-- changes at each use; the one before is kept too, so its use again (a stolen copy) ends the permission. It ends after
-- 30 days unused, at the latest when the organization's limit for personal tokens says, and when it is revoked.
CREATE TABLE oauth_grants (
  id uuid PRIMARY KEY,
  client_id text NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  refresh_hash text UNIQUE,
  previous_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  expires_at timestamptz NOT NULL,
  ends_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX oauth_grants_client ON oauth_grants (client_id);
CREATE INDEX oauth_grants_user ON oauth_grants (user_id, team_id);
CREATE INDEX oauth_grants_team ON oauth_grants (team_id);
CREATE INDEX oauth_grants_previous ON oauth_grants (previous_hash) WHERE previous_hash IS NOT NULL;

-- An authorization code: used once, within a minute, by the application it was given to.
CREATE TABLE oauth_codes (
  code_hash text PRIMARY KEY,
  grant_id uuid NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  resource text,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);
CREATE INDEX oauth_codes_grant ON oauth_codes (grant_id);

-- The access tokens a permission gives (an hour each) are personal tokens for MCP that name it: they stop with it.
ALTER TABLE api_tokens ADD COLUMN grant_id uuid REFERENCES oauth_grants(id) ON DELETE CASCADE;
CREATE INDEX api_tokens_grant ON api_tokens (grant_id) WHERE grant_id IS NOT NULL;
`,
} satisfies Migration;
