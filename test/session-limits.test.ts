import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { addOrganizationAdmin } from '../src/access.js';
import { createOrganization, createTeam, createToken, setMember } from '../src/admin.js';
import { createApp } from '../src/app.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';

/** An organization's limits on sessions and personal tokens. */

const ORIGIN = 'http://localhost';
let world: World;
let app: Hono;

async function req(method: string, path: string, init: { body?: unknown; cookie?: string } = {}) {
  const res = await app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      host: 'localhost',
      ...(init.cookie ? { cookie: init.cookie } : {}),
      ...(method !== 'GET' ? { origin: ORIGIN } : {}),
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}

async function cookieOf(email: string) {
  const r = await req('POST', '/api/auth/login', { body: { email, password: PASSWORD } });
  expect(r.status).toBe(200);
  return r.cookie;
}

/** Makes every open session of this person last used that many minutes ago. */
async function idleFor(email: string, minutes: number) {
  await world.db.query(`UPDATE sessions SET last_seen_at = now() - make_interval(mins => $2) WHERE user_id = (SELECT id FROM users WHERE email = $1)`, [email, minutes]);
}

const signedIn = async (cookie: string) => (await req('GET', '/api/me', { cookie })).status === 200;

let ana: string;

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
  ana = await cookieOf('ana@demo.com');
});

afterAll(async () => {
  await world?.db.close();
});

describe('how long a session may go unused', () => {
  it('is a week unless the organization says less', async () => {
    expect((await req('GET', '/api/admin/orgs/demo', { cookie: ana })).json.sessions).toEqual({ idle_hours: 168, token_max_days: null });
    const luis = await cookieOf('luis@demo.com');
    await idleFor('luis@demo.com', 6 * 24 * 60);
    expect(await signedIn(luis)).toBe(true);
    await idleFor('luis@demo.com', 8 * 24 * 60);
    expect(await signedIn(luis)).toBe(false);
  });

  it('follows the organization, for every session already open', async () => {
    const luis = await cookieOf('luis@demo.com');
    const set = await req('PUT', '/api/admin/orgs/demo/sessions', { cookie: ana, body: { idle_hours: 1 } });
    expect(set.json).toEqual({ idle_hours: 1, token_max_days: null, tokens_shortened: 0 });
    await idleFor('luis@demo.com', 30);
    expect(await signedIn(luis)).toBe(true);
    // Used just now, so it counts from now again.
    await idleFor('luis@demo.com', 61);
    expect(await signedIn(luis)).toBe(false);
    // The person's list of open sessions leaves out the ones that ended.
    const again = await cookieOf('luis@demo.com');
    expect((await req('GET', '/api/me/sessions', { cookie: again })).json.sessions).toHaveLength(1);
  });

  it('is the strictest of the organizations someone belongs to', async () => {
    await createOrganization(world.db, { name: 'Lenient', slug: 'lenient' });
    await createTeam(world.db, { organization: 'lenient', name: 'Ops' });
    await setMember(world.db, { team: 'lenient/ops', email: 'eva@demo.com', role: 'viewer' });
    // Eva is in demo (an hour) and in lenient (a week): an hour.
    const eva = await cookieOf('eva@demo.com');
    await idleFor('eva@demo.com', 90);
    expect(await signedIn(eva)).toBe(false);
    // Back to a week in demo: a week for everyone.
    expect((await req('PUT', '/api/admin/orgs/demo/sessions', { cookie: ana, body: { idle_hours: 168 } })).json.idle_hours).toBe(168);
    const evaAgain = await cookieOf('eva@demo.com');
    await idleFor('eva@demo.com', 90);
    expect(await signedIn(evaAgain)).toBe(true);
  });

  it('takes only the lengths offered, from the organization admins', async () => {
    expect((await req('PUT', '/api/admin/orgs/demo/sessions', { cookie: ana, body: { idle_hours: 5 } })).json.code).toBe('org.session_idle');
    expect((await req('PUT', '/api/admin/orgs/demo/sessions', { cookie: ana, body: { token_max_days: 60 } })).json.code).toBe('org.token_max');
    const luis = await cookieOf('luis@demo.com');
    expect((await req('PUT', '/api/admin/orgs/demo/sessions', { cookie: luis, body: { idle_hours: 1 } })).status).toBeGreaterThanOrEqual(403);
  });
});

describe('how long a personal token may last', () => {
  it('shortens the tokens that last longer when the organization sets a limit', async () => {
    const before = await world.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM api_tokens k JOIN teams t ON t.id = k.team_id JOIN organizations o ON o.id = t.organization_id
        WHERE o.slug = 'demo' AND k.revoked_at IS NULL AND k.expires_at IS NULL`,
    );
    expect(before[0]!.n).toBeGreaterThan(0);
    const elsewhere = await createToken(world.db, { team: 'lenient/ops', email: 'eva@demo.com' });
    const short = await req('POST', '/api/tokens', { cookie: ana, body: { name: 'short', expires_days: 30 } });
    const set = await req('PUT', '/api/admin/orgs/demo/sessions', { cookie: ana, body: { token_max_days: 90 } });
    expect(set.json).toMatchObject({ token_max_days: 90, tokens_shortened: before[0]!.n });
    const tokens = await world.db.query<{ prefix: string; days: number }>(
      `SELECT k.prefix, extract(epoch FROM k.expires_at - now()) / 86400 AS days FROM api_tokens k JOIN teams t ON t.id = k.team_id
        JOIN organizations o ON o.id = t.organization_id WHERE o.slug = 'demo' AND k.revoked_at IS NULL`,
    );
    expect(tokens.every((k) => k.days !== null && Number(k.days) <= 90)).toBe(true);
    // One that ends sooner is left as it was.
    expect(Number(tokens.find((k) => k.prefix === short.json.prefix)!.days)).toBeLessThan(31);
    // A token of another organization is not touched.
    const lenient = await world.db.query<{ expires_at: Date | null }>('SELECT expires_at FROM api_tokens WHERE prefix = $1', [elsewhere.prefix]);
    expect(lenient[0]!.expires_at).toBeNull();
    const log = await req('GET', '/api/admin/orgs/demo/audit', { cookie: ana });
    expect(log.json.entries[0]).toMatchObject({ action: 'org.sessions', details: { token_max_days: 90, tokens_shortened: before[0]!.n } });
  });

  it('makes new tokens within the limit, and says what it is', async () => {
    expect((await req('GET', '/api/tokens', { cookie: ana })).json.max_days).toBe(90);
    expect((await req('POST', '/api/tokens', { cookie: ana, body: { name: 'long', expires_days: 365 } })).json).toMatchObject({ code: 'token.too_long', params: { p1: 90 } });
    expect((await req('POST', '/api/tokens', { cookie: ana, body: { name: 'forever', expires_days: 0 } })).json.code).toBe('token.too_long');
    expect((await req('POST', '/api/tokens', { cookie: ana, body: { name: 'ok', expires_days: 90 } })).status).toBe(200);
    // A client that does not say how long gets the longest the organization allows.
    const unsaid = await req('POST', '/api/tokens', { cookie: ana, body: { name: 'unsaid' } });
    const days = (new Date(unsaid.json.expires_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThanOrEqual(90);
  });

  it('lets tokens last as long as their owners choose once the limit is gone', async () => {
    expect((await req('PUT', '/api/admin/orgs/demo/sessions', { cookie: ana, body: { token_max_days: null } })).json).toMatchObject({ token_max_days: null, tokens_shortened: 0 });
    expect((await req('GET', '/api/tokens', { cookie: ana })).json.max_days).toBeNull();
    expect((await req('POST', '/api/tokens', { cookie: ana, body: { name: 'forever', expires_days: 0 } })).json.expires_at).toBeNull();
  });
});
