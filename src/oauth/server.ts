import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { audit } from '../audit.js';
import { principalFor } from '../auth.js';
import { hashToken, newToken } from '../crypto.js';
import type { Db } from '../db.js';
import { tokenMaxDays } from '../session-limits.js';

/**
 * A small OAuth 2.1 authorization server for the MCP endpoint, so that an AI client (a hosted assistant, a desktop
 * or command-line one) connects each person's own account: they sign in to the platform as usual (password,
 * two-step sign-in, single sign-on), choose the team, and allow it. What the client then gets acts as them, with
 * their role and their access, never more.
 *
 * - Discovery: protected-resource metadata (RFC 9728) points to this server; its metadata (RFC 8414) names the rest.
 * - Clients register themselves (RFC 7591): public clients only, without a secret, each with the addresses it may be
 *   sent back to: https, the loopback (any port, RFC 8252), or an app's own scheme. Unused for 90 days, they go.
 * - Authorization code with PKCE S256 only; a code is used once within a minute, and a code used twice ends the
 *   permission it came from. A resource named (RFC 8707) must be this MCP endpoint.
 * - Access tokens are personal tokens for MCP that last an hour and name the permission; the refresh token changes
 *   at each use, and the one before used again (a stolen copy) ends the permission. A permission ends after 30
 *   days unused, at the organization's limit for personal tokens, when the person leaves the team, or revoked.
 */

export const SCOPE = 'mcp';
export const ACCESS_SECONDS = 3600;
const CODE_SECONDS = 60;
const REQUEST_SECONDS = 600;
export const GRANT_IDLE_DAYS = 30;
const MAX_REDIRECTS = 10;

export const issuerOf = (publicUrl: string) => publicUrl.replace(/\/+$/, '');
export const resourceOf = (publicUrl: string) => `${issuerOf(publicUrl)}/mcp`;
/** Where the 401 of /mcp points clients to. */
export const resourceMetadataUrl = (publicUrl: string) => `${issuerOf(publicUrl)}/.well-known/oauth-protected-resource/mcp`;

export function protectedResourceMetadata(publicUrl: string) {
  return {
    resource: resourceOf(publicUrl),
    authorization_servers: [issuerOf(publicUrl)],
    bearer_methods_supported: ['header'],
    scopes_supported: [SCOPE],
    resource_name: 'Statzy',
  };
}

export function authorizationServerMetadata(publicUrl: string) {
  const issuer = issuerOf(publicUrl);
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

/** An OAuth error, as the token, registration and revocation endpoints answer it (RFC 6749 §5.2, RFC 7591 §3.2.2). */
export class OAuthError extends Error {
  constructor(
    readonly code: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

const random = (bytes: number) => randomBytes(bytes).toString('base64url');
const sha256url = (text: string) => createHash('sha256').update(text, 'ascii').digest('base64url');

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Schemes an application's own scheme can never be: they would run or read something here. */
const NOT_AN_APP = new Set(['http', 'https', 'javascript', 'data', 'file', 'blob', 'about', 'vbscript', 'ftp', 'ws', 'wss', 'mailto', 'tel', 'sms']);

/** Why an address cannot be one an application is sent back to; null when it can. */
export function redirectProblem(uri: unknown): string | null {
  if (typeof uri !== 'string' || !uri || uri.length > 500) return 'it is not an address of at most 500 characters';
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return 'it is not an address';
  }
  if (url.hash || uri.includes('#')) return 'it has a fragment';
  if (url.username || url.password) return 'it carries a user or a password';
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (scheme === 'https') return url.hostname ? null : 'it has no host';
  if (scheme === 'http') return LOOPBACK.has(url.hostname) ? null : 'http is allowed only on this machine (localhost, 127.0.0.1)';
  // An app's own scheme, named after its domain the other way round (com.example.app:/callback).
  if (!/^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+$/.test(scheme) || NOT_AN_APP.has(scheme)) return "its scheme is not https, the loopback's http or an app's own (com.example.app)";
  return null;
}

/** Whether an address is one of a client's: the same, or on the loopback the same but for its port (RFC 8252 §7.3). */
export function redirectMatches(registered: readonly string[], given: string): boolean {
  if (registered.includes(given)) return true;
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) return false;
  return registered.some((r) => {
    try {
      const reg = new URL(r);
      return reg.protocol === 'http:' && reg.hostname === url.hostname && reg.pathname === url.pathname && reg.search === url.search;
    } catch {
      return false;
    }
  });
}

/** An application registering itself (RFC 7591): public, with the addresses it may be sent back to. */
export async function registerClient(db: Db, body: Record<string, unknown>) {
  const uris = body['redirect_uris'];
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECTS) {
    throw new OAuthError('invalid_redirect_uri', `redirect_uris must list from 1 to ${MAX_REDIRECTS} addresses.`);
  }
  for (const uri of uris) {
    const problem = redirectProblem(uri);
    if (problem) throw new OAuthError('invalid_redirect_uri', `${String(uri).slice(0, 200)}: ${problem}.`);
  }
  const method = body['token_endpoint_auth_method'];
  if (method !== undefined && method !== 'none') throw new OAuthError('invalid_client_metadata', 'Only public clients register here: token_endpoint_auth_method must be none.');
  const grants = body['grant_types'];
  if (grants !== undefined && (!Array.isArray(grants) || grants.some((g) => g !== 'authorization_code' && g !== 'refresh_token'))) {
    throw new OAuthError('invalid_client_metadata', 'grant_types may be authorization_code and refresh_token.');
  }
  const responses = body['response_types'];
  if (responses !== undefined && (!Array.isArray(responses) || responses.some((r) => r !== 'code'))) throw new OAuthError('invalid_client_metadata', 'response_types may only be code.');
  const rawName = typeof body['client_name'] === 'string' ? body['client_name'] : '';
  // A name is shown on the consent page: plain text, one line.
  const name = rawName.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100) || 'An application';
  const site = typeof body['client_uri'] === 'string' && /^https:\/\/[^\s]+$/.test(body['client_uri']) && body['client_uri'].length <= 300 ? body['client_uri'] : null;
  const id = `sc_${random(18)}`;
  const redirects = [...new Set(uris as string[])];
  await db.query('INSERT INTO oauth_clients (id, name, redirect_uris, client_uri) VALUES ($1, $2, $3, $4)', [id, name, redirects, site]);
  return {
    client_id: id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: redirects,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    ...(site ? { client_uri: site } : {}),
  };
}

interface ClientRow {
  id: string;
  name: string;
  redirect_uris: string[];
}

const clientOf = async (db: Db, id: unknown): Promise<ClientRow | undefined> =>
  typeof id === 'string' && id.length <= 100 ? (await db.query<ClientRow>('SELECT id, name, redirect_uris FROM oauth_clients WHERE id = $1', [id]))[0] : undefined;

/** An address with the answer of the authorization endpoint in its query. */
function back(redirect: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(redirect);
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) url.searchParams.set(k, v);
  return url.toString();
}

/**
 * The authorization endpoint's request, checked. An unknown client or an address it did not register is said on a
 * page and never followed (an open redirect); anything else wrong goes back to the client as an error. A good one
 * waits ten minutes for the person's answer on the consent page.
 */
export async function authorizeRequest(
  db: Db,
  publicUrl: string,
  q: Record<string, string | undefined>,
): Promise<{ kind: 'consent'; id: string } | { kind: 'redirect'; url: string } | { kind: 'error'; message: string }> {
  const client = await clientOf(db, q['client_id']);
  if (!client) return { kind: 'error', message: 'This application is not registered here, or its registration expired. Connect it again from the application.' };
  const redirect = q['redirect_uri'] ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);
  if (!redirect || !redirectMatches(client.redirect_uris, redirect)) {
    return { kind: 'error', message: 'The address this application asked to be sent back to is not one it registered.' };
  }
  const state = q['state'];
  const fail = (error: string, description: string) => ({ kind: 'redirect' as const, url: back(redirect, { error, error_description: description, state, iss: issuerOf(publicUrl) }) });
  if (state !== undefined && state.length > 500) return fail('invalid_request', 'state is too long.');
  if (q['response_type'] !== 'code') return fail('unsupported_response_type', 'Only response_type=code.');
  if (q['code_challenge_method'] !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(q['code_challenge'] ?? '')) {
    return fail('invalid_request', 'PKCE is required: code_challenge with code_challenge_method=S256.');
  }
  const scope = q['scope']?.trim();
  if (scope && scope.split(/\s+/).some((s) => s !== SCOPE)) return fail('invalid_scope', `The only scope is ${SCOPE}.`);
  const resource = q['resource'];
  if (resource !== undefined && !sameResource(resource, publicUrl)) return fail('invalid_target', `The resource here is ${resourceOf(publicUrl)}.`);
  const id = random(24);
  await db.query(
    'INSERT INTO oauth_requests (id, client_id, redirect_uri, state, code_challenge, scope, resource) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [id, client.id, redirect, state ?? null, q['code_challenge'], scope || null, resource ?? null],
  );
  return { kind: 'consent', id };
}

/** The MCP endpoint, written with or without its last slash; the platform's own address names it too. */
function sameResource(given: string, publicUrl: string): boolean {
  const trim = (s: string) => s.replace(/\/+$/, '');
  return trim(given) === trim(resourceOf(publicUrl)) || trim(given) === issuerOf(publicUrl);
}

interface RequestRow {
  id: string;
  client_id: string;
  client_name: string;
  redirect_uri: string;
  state: string | null;
  code_challenge: string;
  resource: string | null;
}

const pending = async (db: Db, id: string): Promise<RequestRow | undefined> =>
  /^[A-Za-z0-9_-]{32}$/.test(id)
    ? (
        await db.query<RequestRow>(
          `SELECT r.id, r.client_id, c.name AS client_name, r.redirect_uri, r.state, r.code_challenge, r.resource
             FROM oauth_requests r JOIN oauth_clients c ON c.id = r.client_id
            WHERE r.id = $1 AND r.created_at > now() - make_interval(secs => $2)`,
          [id, REQUEST_SECONDS],
        )
      )[0]
    : undefined;

/** What the consent page shows: who asks, where the answer goes, and the person's teams to choose from. */
export async function requestView(db: Db, id: string, userId: string) {
  const r = await pending(db, id);
  if (!r) return null;
  const teams = await db.query<{ ref: string; name: string; organization: string; role: string }>(
    `SELECT o.slug || '/' || t.slug AS ref, t.name, o.name AS organization, m.role
       FROM team_members m JOIN teams t ON t.id = m.team_id JOIN organizations o ON o.id = t.organization_id
      WHERE m.user_id = $1 ORDER BY lower(o.name), lower(t.name)`,
    [userId],
  );
  const target = new URL(r.redirect_uri);
  return {
    client: r.client_name,
    // Where the answer goes, as people can check it: the site, or "this computer" for a local application.
    sent_to: target.protocol === 'http:' ? 'localhost' : target.protocol === 'https:' ? target.host : target.protocol.slice(0, -1),
    teams,
  };
}

/**
 * The person's answer. Denied, the client hears so. Allowed, for one of their teams, a permission is made and the
 * client gets a code for it. The request is used once either way.
 */
export async function decide(db: Db, id: string, userId: string, answer: { allow: boolean; team?: string | undefined }, publicUrl: string): Promise<{ redirect: string } | null> {
  const r = await pending(db, id);
  if (!r) return null;
  const taken = await db.query('DELETE FROM oauth_requests WHERE id = $1 RETURNING id', [id]);
  if (!taken.length) return null;
  const iss = issuerOf(publicUrl);
  if (!answer.allow) return { redirect: back(r.redirect_uri, { error: 'access_denied', error_description: 'The person did not allow it.', state: r.state, iss }) };
  const [team] = await db.query<{ id: string; organization_id: string }>(
    `SELECT t.id, t.organization_id FROM teams t JOIN organizations o ON o.id = t.organization_id WHERE o.slug || '/' || t.slug = $1`,
    [answer.team ?? ''],
  );
  const who = team ? await principalFor(db, userId, team.id) : null;
  if (!team || !who) return { redirect: back(r.redirect_uri, { error: 'access_denied', error_description: 'Not a member of that team.', state: r.state, iss }) };
  const max = await tokenMaxDays(db, team.id);
  const grantId = randomUUID();
  const code = random(32);
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO oauth_grants (id, client_id, user_id, team_id, expires_at, ends_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(days => $5), CASE WHEN $6::int IS NULL THEN NULL ELSE now() + make_interval(days => $6::int) END)`,
      [grantId, r.client_id, userId, team.id, GRANT_IDLE_DAYS, max],
    );
    await tx.query('INSERT INTO oauth_codes (code_hash, grant_id, redirect_uri, code_challenge, resource) VALUES ($1, $2, $3, $4, $5)', [
      hashToken(code),
      grantId,
      r.redirect_uri,
      r.code_challenge,
      r.resource,
    ]);
  });
  await audit(db, { organizationId: team.organization_id, teamId: team.id, actorId: userId, action: 'oauth.grant', target: r.client_name, details: { client: r.client_id } });
  return { redirect: back(r.redirect_uri, { code, state: r.state, iss }) };
}

/** Ends a permission: its refresh token, and every access token it gave. */
export async function revokeGrant(db: Db, grantId: string): Promise<void> {
  await db.query('UPDATE oauth_grants SET revoked_at = now(), refresh_hash = NULL WHERE id = $1 AND revoked_at IS NULL', [grantId]);
  await db.query('UPDATE api_tokens SET revoked_at = now() WHERE grant_id = $1 AND revoked_at IS NULL', [grantId]);
}

interface GrantRow {
  id: string;
  client_id: string;
  client_name: string;
  user_id: string;
  team_id: string;
  ends_at: Date | string | null;
}

/**
 * An access token for the permission, and a new refresh token in place of the one before (`was`: none yet for a
 * code). Two requests with the same refresh token at once: only one of them gets tokens.
 */
async function issue(db: Db, g: GrantRow, was: string | null) {
  const refresh = `rt_${random(32)}`;
  const access = newToken();
  await db.transaction(async (tx) => {
    const rotated = await tx.query(
      `UPDATE oauth_grants SET previous_hash = refresh_hash, refresh_hash = $2, last_used_at = now(),
              expires_at = CASE WHEN ends_at IS NULL THEN now() + make_interval(days => $3) ELSE least(ends_at, now() + make_interval(days => $3)) END
        WHERE id = $1 AND refresh_hash IS NOT DISTINCT FROM $4 RETURNING id`,
      [g.id, hashToken(refresh), GRANT_IDLE_DAYS, was],
    );
    if (!rotated.length) throw new OAuthError('invalid_grant', 'The refresh token was used at the same time by another request.');
    await tx.query(
      `INSERT INTO api_tokens (id, user_id, team_id, name, prefix, token_hash, expires_at, scope, grant_id)
       VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7), 'mcp', $8)`,
      [randomUUID(), g.user_id, g.team_id, g.client_name.slice(0, 80), access.prefix, access.hash, ACCESS_SECONDS, g.id],
    );
    await tx.query('UPDATE oauth_clients SET last_used_at = now() WHERE id = $1', [g.client_id]);
  });
  return { access_token: access.token, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: SCOPE };
}

const GRANT_SELECT = `SELECT g.id, g.client_id, c.name AS client_name, g.user_id, g.team_id, g.ends_at
                        FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id`;

const live = `g.revoked_at IS NULL AND g.expires_at > now() AND (g.ends_at IS NULL OR g.ends_at > now())`;

/** The token endpoint: a code (with its PKCE verifier) or a refresh token for tokens. */
export async function token(db: Db, publicUrl: string, form: Record<string, string | undefined>) {
  const grantType = form['grant_type'];
  const clientId = form['client_id'];
  if (!clientId) throw new OAuthError('invalid_request', 'client_id is required.');
  if (grantType === 'authorization_code') {
    const code = form['code'];
    const verifier = form['code_verifier'];
    if (!code || !verifier || !form['redirect_uri']) throw new OAuthError('invalid_request', 'code, code_verifier and redirect_uri are required.');
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new OAuthError('invalid_request', 'code_verifier is 43 to 128 characters of A-Z, a-z, 0-9 and - . _ ~.');
    const [c] = await db.query<{ grant_id: string; redirect_uri: string; code_challenge: string; resource: string | null; used: boolean; fresh: boolean }>(
      `SELECT grant_id, redirect_uri, code_challenge, resource, used_at IS NOT NULL AS used, created_at > now() - make_interval(secs => $2) AS fresh
         FROM oauth_codes WHERE code_hash = $1`,
      [hashToken(code), CODE_SECONDS],
    );
    if (!c) throw new OAuthError('invalid_grant', 'The code is not valid.');
    // Used before: someone else has it. The permission it came from ends.
    const first = c.used ? [] : await db.query('UPDATE oauth_codes SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL RETURNING grant_id', [hashToken(code)]);
    if (!first.length) {
      await revokeGrant(db, c.grant_id);
      throw new OAuthError('invalid_grant', 'The code was used already.');
    }
    const [g] = await db.query<GrantRow>(`${GRANT_SELECT} WHERE g.id = $1 AND ${live}`, [c.grant_id]);
    if (!c.fresh || !g || g.client_id !== clientId || c.redirect_uri !== form['redirect_uri'] || sha256url(verifier) !== c.code_challenge) {
      throw new OAuthError('invalid_grant', 'The code does not match this request: it expired, or another client, address or verifier.');
    }
    const resource = form['resource'];
    if (resource !== undefined && !sameResource(resource, publicUrl)) throw new OAuthError('invalid_target', `The resource here is ${resourceOf(publicUrl)}.`);
    if (!(await principalFor(db, g.user_id, g.team_id))) throw new OAuthError('invalid_grant', 'The person is no longer a member of that team.');
    return issue(db, g, null);
  }
  if (grantType === 'refresh_token') {
    const refresh = form['refresh_token'];
    if (!refresh) throw new OAuthError('invalid_request', 'refresh_token is required.');
    const hash = hashToken(refresh);
    const [g] = await db.query<GrantRow & { usable: boolean }>(
      `SELECT g.id, g.client_id, c.name AS client_name, g.user_id, g.team_id, g.ends_at, (${live}) AS usable
         FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id WHERE g.refresh_hash = $1`,
      [hash],
    );
    if (!g) {
      // A refresh token replaced already, used again: a copy was taken. The permission ends.
      const [stolen] = await db.query<{ id: string }>('SELECT id FROM oauth_grants WHERE previous_hash = $1', [hash]);
      if (stolen) await revokeGrant(db, stolen.id);
      throw new OAuthError('invalid_grant', 'The refresh token is not valid.');
    }
    if (!g.usable || g.client_id !== clientId) throw new OAuthError('invalid_grant', 'The refresh token is not valid.');
    if (!(await principalFor(db, g.user_id, g.team_id))) {
      await revokeGrant(db, g.id);
      throw new OAuthError('invalid_grant', 'The person is no longer a member of that team.');
    }
    return issue(db, g, hash);
  }
  throw new OAuthError('unsupported_grant_type', 'grant_type is authorization_code or refresh_token.');
}

/** Token revocation (RFC 7009): a refresh token ends its permission; an access token ends itself. Always answered alike. */
export async function revokeToken(db: Db, form: Record<string, string | undefined>): Promise<void> {
  const value = form['token'];
  if (!value || value.length > 300) return;
  const hash = hashToken(value);
  const [g] = await db.query<{ id: string }>('SELECT id FROM oauth_grants WHERE refresh_hash = $1', [hash]);
  if (g) return revokeGrant(db, g.id);
  await db.query('UPDATE api_tokens SET revoked_at = now() WHERE token_hash = $1 AND grant_id IS NOT NULL AND revoked_at IS NULL', [hash]);
}

/** The applications a person connected, in each of their teams, that still work. */
export async function connectedApps(db: Db, userId: string) {
  const rows = await db.query<{ id: string; client: string; client_uri: string | null; team: string; team_name: string; created_at: Date | string; last_used_at: Date | string | null }>(
    `SELECT g.id, c.name AS client, c.client_uri, o.slug || '/' || t.slug AS team, t.name AS team_name, g.created_at, g.last_used_at
       FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id JOIN teams t ON t.id = g.team_id JOIN organizations o ON o.id = t.organization_id
      WHERE g.user_id = $1 AND g.refresh_hash IS NOT NULL AND ${live}
      ORDER BY g.created_at DESC`,
    [userId],
  );
  const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());
  return rows.map((r) => ({ ...r, created_at: iso(r.created_at)!, last_used_at: iso(r.last_used_at) }));
}

/** A person ends one of their permissions; in the activity log of its team. */
export async function disconnectApp(db: Db, userId: string, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const [g] = await db.query<{ id: string; client: string; team_id: string; organization_id: string }>(
    `SELECT g.id, c.name AS client, g.team_id, t.organization_id FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id JOIN teams t ON t.id = g.team_id
      WHERE g.id = $1 AND g.user_id = $2 AND g.revoked_at IS NULL`,
    [id, userId],
  );
  if (!g) return false;
  await revokeGrant(db, g.id);
  await audit(db, { organizationId: g.organization_id, teamId: g.team_id, actorId: userId, action: 'oauth.revoke', target: g.client, details: {} });
  return true;
}
