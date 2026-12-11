import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createHash, randomBytes } from 'node:crypto';
import { createApp } from '../src/app.js';
import { listTokens, removeMember } from '../src/admin.js';
import { authenticate } from '../src/auth.js';
import { sweep } from '../src/housekeeping.js';
import { redirectMatches, redirectProblem } from '../src/oauth/server.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * OAuth for the MCP endpoint (FEAT-10): an AI client registers itself, sends the person to sign in and allow it for
 * one of their teams, and gets tokens that act as that person there: PKCE S256 only, codes once, refresh tokens
 * that change at each use and end the permission when a stolen copy is used, and the person's own list to end one.
 * Ana leads demo/spain and is a viewer in demo/colombia.
 */

const BASE = 'http://127.0.0.1:4000';
let world: World;
let app: Hono;
const ana = new TestClient(() => app);
const CALLBACK = 'https://assistant.example.com/oauth/callback';

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

/** A request without the session cookie: what an application sends. */
const raw = (path: string, init: RequestInit & { form?: Record<string, string> } = {}) =>
  app.request(`http://localhost${path}`, {
    ...init,
    headers: { host: 'localhost', ...(init.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(init.headers as Record<string, string> | undefined) },
    ...(init.form ? { body: new URLSearchParams(init.form).toString() } : {}),
  });

const register = async (body: Record<string, unknown>) => {
  const res = await raw('/oauth/register', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  return { status: res.status, json: (await res.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

const authorize = async (params: Record<string, string>) => {
  const res = await raw(`/oauth/authorize?${new URLSearchParams(params).toString()}`, { redirect: 'manual' });
  return { status: res.status, location: res.headers.get('location'), text: res.status === 400 ? await res.text() : '' };
};

const tokenCall = async (form: Record<string, string>) => {
  const res = await raw('/oauth/token', { method: 'POST', form });
  return { status: res.status, json: (await res.json()) as Record<string, any>, headers: res.headers }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

/** The whole way to tokens: registered, asked, allowed by Ana for a team, the code exchanged. */
async function connect(team = 'demo/spain', redirect = CALLBACK) {
  const client = (await register({ client_name: 'Example Assistant', redirect_uris: [redirect] })).json;
  const { verifier, challenge } = pkce();
  const asked = await authorize({ response_type: 'code', client_id: client['client_id'], redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: `${BASE}/mcp` });
  const request = new URL(asked.location!, 'http://localhost').searchParams.get('request')!;
  const answer = await ana.req('POST', `/api/oauth/requests/${request}`, { allow: true, team });
  const back = new URL(answer.json.redirect);
  const tokens = await tokenCall({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, redirect_uri: redirect, client_id: client['client_id'], code_verifier: verifier });
  return { client: client['client_id'] as string, back, tokens: tokens.json, verifier };
}

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await ana.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
});

afterAll(async () => {
  await world?.files.closeAll();
  await world?.db.close();
});

describe('discovery', () => {
  it('the MCP endpoint says where to learn how to get a token', async () => {
    const res = await raw('/mcp', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(`Bearer realm="statzy", resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });

  it('names this server, its endpoints, PKCE S256 and public clients, readable from other sites', async () => {
    const resource = await raw('/.well-known/oauth-protected-resource/mcp');
    expect(await resource.json()).toEqual({ resource: `${BASE}/mcp`, authorization_servers: [BASE], bearer_methods_supported: ['header'], scopes_supported: ['mcp'], resource_name: 'Statzy' });
    expect(resource.headers.get('access-control-allow-origin')).toBe('*');
    expect((await raw('/.well-known/oauth-protected-resource')).status).toBe(200);
    const server = (await (await raw('/.well-known/oauth-authorization-server')).json()) as Record<string, unknown>;
    expect(server).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
    });
    expect((await raw('/oauth/token', { method: 'OPTIONS' })).headers.get('access-control-allow-methods')).toContain('POST');
  });
});

describe('registering an application', () => {
  it('takes https, the loopback and an app’s own scheme; nothing that could run or read here', () => {
    expect(redirectProblem('https://claude.ai/api/mcp/auth_callback')).toBeNull();
    expect(redirectProblem('http://localhost:33418/callback')).toBeNull();
    expect(redirectProblem('http://127.0.0.1/cb')).toBeNull();
    expect(redirectProblem('com.example.desktop:/oauth')).toBeNull();
    expect(redirectProblem('http://evil.example.com/cb')).toMatch(/only on this machine/);
    expect(redirectProblem('javascript:alert(1)')).not.toBeNull();
    expect(redirectProblem('data:text/html,x')).not.toBeNull();
    expect(redirectProblem('https://a.example.com/cb#frag')).toMatch(/fragment/);
    expect(redirectProblem('https://user:pw@a.example.com/cb')).toMatch(/user or a password/);
    // The loopback may come back on another port; anything else exactly as registered.
    expect(redirectMatches(['http://localhost:1/cb'], 'http://localhost:5555/cb')).toBe(true);
    expect(redirectMatches(['http://localhost:1/cb'], 'http://localhost:5555/other')).toBe(false);
    expect(redirectMatches([CALLBACK], `${CALLBACK}?x=1`)).toBe(false);
  });

  it('gives a public client its id, and refuses a secret or a bad address', async () => {
    const ok = await register({ client_name: 'Example <b>Assistant</b>\n', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' });
    expect(ok.status).toBe(201);
    expect(ok.json).toMatchObject({ client_id: expect.stringMatching(/^sc_/), client_name: 'Example bAssistant/b', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' });
    expect((await register({ redirect_uris: ['http://evil.example.com/cb'] })).json).toMatchObject({ error: 'invalid_redirect_uri' });
    expect((await register({ redirect_uris: [] })).json).toMatchObject({ error: 'invalid_redirect_uri' });
    expect((await register({ redirect_uris: [CALLBACK], token_endpoint_auth_method: 'client_secret_basic' })).json).toMatchObject({ error: 'invalid_client_metadata' });
  });
});

describe('asking a person', () => {
  it('never sends anyone to an address the application did not register', async () => {
    const client = (await register({ client_name: 'X', redirect_uris: [CALLBACK] })).json['client_id'];
    const { challenge } = pkce();
    const unknown = await authorize({ response_type: 'code', client_id: 'sc_nope', redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256' });
    expect(unknown).toMatchObject({ status: 400, location: null });
    const elsewhere = await authorize({ response_type: 'code', client_id: client, redirect_uri: 'https://evil.example.com/cb', code_challenge: challenge, code_challenge_method: 'S256' });
    expect(elsewhere).toMatchObject({ status: 400, location: null });
    expect(elsewhere.text).toMatch(/not one it registered/);
  });

  it('sends back what is wrong with the rest: no PKCE, another scope or resource', async () => {
    const client = (await register({ client_name: 'X', redirect_uris: [CALLBACK] })).json['client_id'];
    const { challenge } = pkce();
    const noPkce = await authorize({ response_type: 'code', client_id: client, redirect_uri: CALLBACK, state: 's1' });
    expect(noPkce.status).toBe(302);
    const back = new URL(noPkce.location!);
    expect([back.origin + back.pathname, back.searchParams.get('error'), back.searchParams.get('state'), back.searchParams.get('iss')]).toEqual([CALLBACK, 'invalid_request', 's1', BASE]);
    const plain = await authorize({ response_type: 'code', client_id: client, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'plain' });
    expect(new URL(plain.location!).searchParams.get('error')).toBe('invalid_request');
    const scope = await authorize({ response_type: 'code', client_id: client, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', scope: 'admin' });
    expect(new URL(scope.location!).searchParams.get('error')).toBe('invalid_scope');
    const target = await authorize({ response_type: 'code', client_id: client, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://other.example.com/mcp' });
    expect(new URL(target.location!).searchParams.get('error')).toBe('invalid_target');
  });

  it('shows the person who asks, where the answer goes and their teams; a denial goes back as one', async () => {
    const client = (await register({ client_name: 'Example Assistant', redirect_uris: [CALLBACK] })).json['client_id'];
    const { challenge } = pkce();
    const asked = await authorize({ response_type: 'code', client_id: client, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state: 'st' });
    expect(asked.status).toBe(302);
    expect(asked.location).toMatch(/^\/oauth\/consent\?request=[A-Za-z0-9_-]{32}$/);
    const request = new URL(asked.location!, 'http://localhost').searchParams.get('request')!;
    // Signed out, nothing is said about it.
    expect((await raw(`/api/oauth/requests/${request}`)).status).toBe(401);
    const view = await ana.req('GET', `/api/oauth/requests/${request}`);
    expect(view.json).toEqual({
      client: 'Example Assistant',
      sent_to: 'assistant.example.com',
      teams: [
        { ref: 'demo/colombia', name: 'Colombia', organization: 'Demo Company', role: 'viewer' },
        { ref: 'demo/spain', name: 'Spain', organization: 'Demo Company', role: 'lead' },
      ],
    });
    const denied = await ana.req('POST', `/api/oauth/requests/${request}`, { allow: false });
    const back = new URL(denied.json.redirect);
    expect([back.searchParams.get('error'), back.searchParams.get('state')]).toEqual(['access_denied', 'st']);
    // Answered once: gone.
    expect((await ana.req('GET', `/api/oauth/requests/${request}`)).json).toMatchObject({ code: 'oauth.request_gone' });
  });
});

describe('tokens', () => {
  it('a code with its verifier gives tokens that act as the person in the team they chose', async () => {
    const { back, tokens } = await connect();
    expect([back.searchParams.get('state'), back.searchParams.get('iss')]).toEqual(['xyz', BASE]);
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'mcp', access_token: expect.stringMatching(/^pt_/), refresh_token: expect.stringMatching(/^rt_/) });
    const who = await authenticate(world.db, tokens['access_token']);
    expect(who).toMatchObject({ email: 'ana@demo.com', teamSlug: 'spain', role: 'lead' });
    // It opens MCP, not the read API.
    expect(await authenticate(world.db, tokens['access_token'], 'api')).toBeNull();
    const mcp = await raw('/mcp', { method: 'POST', headers: { authorization: `Bearer ${tokens['access_token']}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
    expect(mcp.status).not.toBe(401);
    // The hour's tokens are not personal tokens to manage.
    expect((await listTokens(world.db, { userId: who!.userId, teamId: who!.teamId })).map((t) => t.prefix)).not.toContain(tokens['access_token'].slice(0, 11));
    const [granted] = await world.db.query<{ action: string; target: string }>("SELECT action, target FROM audit_log WHERE action = 'oauth.grant' ORDER BY id DESC LIMIT 1");
    expect(granted).toEqual({ action: 'oauth.grant', target: 'Example Assistant' });
  });

  it('a code goes with its verifier, its address and its client, once; used twice it ends the permission', async () => {
    const client = (await register({ client_name: 'X', redirect_uris: [CALLBACK] })).json['client_id'];
    const { verifier, challenge } = pkce();
    const asked = await authorize({ response_type: 'code', client_id: client, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256' });
    const request = new URL(asked.location!, 'http://localhost').searchParams.get('request')!;
    const code = new URL((await ana.req('POST', `/api/oauth/requests/${request}`, { allow: true, team: 'demo/spain' })).json.redirect).searchParams.get('code')!;
    const base = { grant_type: 'authorization_code', code, redirect_uri: CALLBACK, client_id: client };
    expect((await tokenCall({ ...base, code_verifier: pkce().verifier })).json).toMatchObject({ error: 'invalid_grant' });
    // That attempt used it: the right verifier now finds it used, and the permission ends.
    const again = await tokenCall({ ...base, code_verifier: verifier });
    expect(again).toMatchObject({ status: 400, json: { error: 'invalid_grant' } });
    expect(again.headers.get('cache-control')).toBe('no-store');
  });

  it('a refresh token changes at each use; the one before used again ends the permission', async () => {
    const { client, tokens } = await connect();
    const next = await tokenCall({ grant_type: 'refresh_token', refresh_token: tokens['refresh_token'], client_id: client });
    expect(next.status).toBe(200);
    expect(next.json['refresh_token']).not.toBe(tokens['refresh_token']);
    expect(await authenticate(world.db, next.json['access_token'])).not.toBeNull();
    // Another client cannot use it.
    expect((await tokenCall({ grant_type: 'refresh_token', refresh_token: next.json['refresh_token'], client_id: 'sc_other' })).json).toMatchObject({ error: 'invalid_grant' });
    // The old one again: someone copied it. Everything of this permission stops.
    expect((await tokenCall({ grant_type: 'refresh_token', refresh_token: tokens['refresh_token'], client_id: client })).json).toMatchObject({ error: 'invalid_grant' });
    expect(await authenticate(world.db, next.json['access_token'])).toBeNull();
    expect((await tokenCall({ grant_type: 'refresh_token', refresh_token: next.json['refresh_token'], client_id: client })).json).toMatchObject({ error: 'invalid_grant' });
  });

  it('a local application comes back to the loopback on any port', async () => {
    const { tokens } = await connect('demo/colombia', 'http://127.0.0.1:41000/callback');
    expect(await authenticate(world.db, tokens['access_token'])).toMatchObject({ teamSlug: 'colombia', role: 'viewer' });
  });
});

describe('ending a connection', () => {
  it('the person sees their connected applications and ends one: its tokens stop', async () => {
    const { tokens } = await connect();
    const list = await ana.req('GET', '/api/me/connected-apps');
    const mine = list.json.apps.find((a: { team: string; client: string }) => a.team === 'demo/spain' && a.client === 'Example Assistant');
    expect(mine).toMatchObject({ team_name: 'Spain', last_used_at: expect.any(String) });
    expect((await ana.req('DELETE', `/api/me/connected-apps/${mine.id}`)).json).toEqual({ ok: true });
    expect(await authenticate(world.db, tokens['access_token'])).toBeNull();
    const [logged] = await world.db.query<{ action: string }>("SELECT action FROM audit_log WHERE action = 'oauth.revoke'");
    expect(logged).toBeTruthy();
  });

  it('the application revokes it itself', async () => {
    const { client, tokens } = await connect();
    expect((await raw('/oauth/revoke', { method: 'POST', form: { token: tokens['refresh_token'], client_id: client } })).status).toBe(200);
    expect(await authenticate(world.db, tokens['access_token'])).toBeNull();
  });

  it('leaving the team ends it, and housekeeping clears what ended', async () => {
    const { client, tokens } = await connect('demo/colombia');
    await removeMember(world.db, { team: 'demo/colombia', email: 'ana@demo.com' });
    expect(await authenticate(world.db, tokens['access_token'])).toBeNull();
    expect((await tokenCall({ grant_type: 'refresh_token', refresh_token: tokens['refresh_token'], client_id: client })).json).toMatchObject({ error: 'invalid_grant' });
    await world.db.query("UPDATE oauth_requests SET created_at = now() - interval '2 hours'");
    const done = await sweep(world.db);
    expect(done['oauth_requests']).toBeGreaterThanOrEqual(0);
    expect((await world.db.query('SELECT 1 FROM oauth_requests')).length).toBe(0);
  });
});
