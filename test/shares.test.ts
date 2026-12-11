import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { hashToken } from '../src/crypto.js';
import { SHARE_QUERIES } from '../src/http/routes/sharing.js';
import { Dashboards } from '../src/dashboards/service.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';

/** Share links: a published dashboard opens, read-only, for someone outside the team. */

const ORIGIN = 'http://localhost';
let world: World;
let app: Hono;

const req = async (method: string, path: string, body: unknown, cookie: string, headers: Record<string, string> = {}) => {
  const res = await app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      host: 'localhost',
      ...(cookie ? { cookie } : {}),
      ...(method !== 'GET' ? { origin: ORIGIN } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const set = res.headers.get('set-cookie');
  const text = await res.text();
  let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json, text, headers: res.headers, cookie: set ? set.split(';')[0]! : cookie };
};
const signIn = async (email: string, team = 'demo/spain') => {
  const cookie = (await req('POST', '/api/auth/login', { email, password: PASSWORD }, '')).cookie;
  await req('POST', '/api/me/team', { team }, cookie);
  return cookie;
};
const tokenOf = (url: string) => url.slice(url.indexOf('/s/') + 3);

let ana = '';
let luis = '';
let token = '';

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  const who = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, who).saveDataset(DATASET);
  await new Dashboards(world.services, who).save({ name: 'sales', doc: { ...sampleDashboard(), drill: undefined }, source: 'mcp' });
  ana = await signIn('ana@demo.com');
  luis = await signIn('luis@demo.com');
});

afterAll(async () => {
  await world?.db.close();
});

describe('creating a link', () => {
  it('needs a published dashboard and someone who can edit it', async () => {
    expect(await req('POST', '/api/dashboards/sales/links', { expires_days: 30 }, ana)).toMatchObject({ status: 400, json: { code: 'share.unpublished' } });
    expect((await req('POST', '/api/dashboards/sales/publish', { visibility: 'team', version: 1 }, ana)).status).toBe(200);
    expect((await req('POST', '/api/dashboards/sales/links', { expires_days: 30 }, luis)).status).toBe(403);
    expect(await req('POST', '/api/dashboards/sales/links', { expires_days: 12 }, ana)).toMatchObject({ status: 400, json: { code: 'share.expiry' } });
    expect(await req('POST', '/api/dashboards/sales/links', { expires_days: 7, password: 'short' }, ana)).toMatchObject({ status: 400, json: { code: 'share.password_short' } });

    const created = await req('POST', '/api/dashboards/sales/links', { expires_days: 30, label: 'For the board' }, ana);
    expect(created.status).toBe(200);
    expect(created.json.url).toMatch(/^http:\/\/127\.0\.0\.1:4000\/s\/sl_[\w-]{32}$/);
    token = tokenOf(created.json.url);
    const days = (new Date(created.json.expires_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);

    const list = await req('GET', '/api/dashboards/sales/links', undefined, ana);
    expect(list.json).toMatchObject({ enabled: true, links: [{ prefix: created.json.prefix, label: 'For the board', created_by: 'Ana', password: false, uses: 0, status: 'active' }] });
    // The token itself is never shown again.
    expect(list.text).not.toContain(token);
  });
});

describe('opening a link', () => {
  it('shows the published version and its data to anyone, without the datasets behind it', async () => {
    const page = await req('GET', `/api/shared/${token}`, undefined, '');
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.json).toMatchObject({ title: 'Sales', team: 'Spain', version: { number: 1 }, currency: 'USD' });
    expect(page.json.doc.data).toEqual({ sales: { label: 'sales' } });
    expect(page.text).not.toContain('sales_by_campaign');
    expect(page.json.frame_html).toContain('data-pt-node');

    const data = await req('GET', `/api/shared/${token}/data?period=last_7_days`, undefined, '');
    expect(data.status).toBe(200);
    expect(data.json.data.sales.rows.length).toBeGreaterThan(0);
    expect(data.json.filters.period.preset).toBe('last_7_days');
    const csv = await req('GET', `/api/shared/${token}/csv/sales`, undefined, '');
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toContain('text/csv');

    // A later draft is not shown until it is published.
    const who = (await authenticate(world.db, world.tokens.anaSpain))!;
    await new Dashboards(world.services, who).save({ name: 'sales', doc: { ...sampleDashboard(), title: 'Sales (draft)' }, source: 'mcp' });
    expect((await req('GET', `/api/shared/${token}`, undefined, '')).json.title).toBe('Sales');
    expect((await req('GET', '/api/dashboards/sales/links', undefined, ana)).json.links[0]).toMatchObject({ uses: 2 });

    expect(await req('GET', '/api/shared/sl_nope', undefined, '')).toMatchObject({ status: 404, json: { code: 'share.gone' } });
    // Errors say nothing about the team's servers to someone outside it.
    const broken = await req('GET', `/api/shared/${token}/csv/nope`, undefined, '');
    expect(broken).toMatchObject({ status: 404, json: { code: 'dashboard.no_source' } });
    expect((await req('GET', '/api/shared/pt_something', undefined, '')).status).toBe(404);
  });

  it('hides from outsiders why the data could not be read', async () => {
    const original = world.services.pool.get.bind(world.services.pool);
    world.services.pool.get = (conn) => {
      const connector = original(conn);
      return { ...connector, query: async () => Promise.reject(new (await import('../src/errors.js')).UserError('Cannot reach the database server (connect ETIMEDOUT 10.0.0.7:8123).')) };
    };
    try {
      const data = await req('GET', `/api/shared/${token}/data?fresh=1&period=yesterday`, undefined, '');
      expect(data.status).toBe(200);
      expect(data.json.data.sales).toEqual({ error: 'These figures cannot be loaded right now. Try again later.' });
      expect(data.text).not.toContain('10.0.0.7');
      const csv = await req('GET', `/api/shared/${token}/csv/sales?period=yesterday`, undefined, '');
      expect(csv).toMatchObject({ status: 503, json: { code: 'share.unavailable' } });
      expect(csv.text).not.toContain('10.0.0.7');
      // Members of the team still see what went wrong.
      const inside = await req('GET', '/api/dashboards/sales/data?period=yesterday', undefined, ana);
      expect(inside.json.data.sales.error).toContain('10.0.0.7');
    } finally {
      world.services.pool.get = original;
    }
  });

  it('asks for the password when the link has one, and stops guessing', async () => {
    const created = await req('POST', '/api/dashboards/sales/links', { expires_days: 7, password: 'correct horse' }, ana);
    const t = tokenOf(created.json.url);
    expect(await req('GET', `/api/shared/${t}`, undefined, '')).toMatchObject({ status: 401, json: { needs_password: true } });
    expect((await req('GET', `/api/shared/${t}/data`, undefined, '')).status).toBe(401);
    expect(await req('POST', `/api/shared/${t}/unlock`, { password: 'wrong one' }, '')).toMatchObject({ status: 400, json: { code: 'share.wrong_password' } });
    const key = (await req('POST', `/api/shared/${t}/unlock`, { password: 'correct horse' }, '')).json.key as string;
    expect(key).toMatch(/^[\w-]{32}$/);
    expect((await req('GET', `/api/shared/${t}`, undefined, '', { 'x-share-key': key })).status).toBe(200);
    expect((await req('GET', `/api/shared/${t}/data`, undefined, '', { 'x-share-key': key })).status).toBe(200);
    // A key of another link does not open this one.
    const other = tokenOf((await req('POST', '/api/dashboards/sales/links', { expires_days: 7, password: 'battery staple' }, ana)).json.url);
    expect((await req('GET', `/api/shared/${other}`, undefined, '', { 'x-share-key': key })).status).toBe(401);
    expect((await req('GET', `/api/shared/${other}/data`, undefined, '', { 'x-share-key': key })).status).toBe(401);
    for (let i = 0; i < 10; i++) await req('POST', `/api/shared/${t}/unlock`, { password: `guess ${i}` }, '');
    expect(await req('POST', `/api/shared/${t}/unlock`, { password: 'correct horse' }, '')).toMatchObject({ status: 400, json: { code: 'share.locked' } });
  });

  it('brakes a visitor who sends query after query, and only what runs queries', async () => {
    const created = await req('POST', '/api/dashboards/sales/links', { expires_days: 7 }, ana);
    const t = tokenOf(created.json.url);
    const [link] = await world.db.query<{ id: string }>('SELECT id FROM share_links WHERE token_hash = $1', [hashToken(t)]);
    expect((await req('GET', `/api/shared/${t}/data?period=yesterday`, undefined, '')).status).toBe(200);
    // As if this visitor had already sent the window's six hundred.
    await world.db.query('UPDATE rate_limits SET count = 600 WHERE key_hash = $1', [SHARE_QUERIES.keyHash(`${link!.id}\nunknown`)]);
    for (const path of ['data?period=last_7_days', 'csv/sales', 'drill/x', 'drill/x/csv']) {
      const braked = await req('GET', `/api/shared/${t}/${path}`, undefined, '');
      expect(braked, path).toMatchObject({ status: 429, json: { code: 'share.too_many' } });
      // How long until the window of ten minutes ends.
      expect(Number(braked.headers.get('retry-after'))).toBeGreaterThan(500);
      expect(Number(braked.headers.get('retry-after'))).toBeLessThanOrEqual(600);
    }
    // The page itself still opens, and another link is not braked.
    expect((await req('GET', `/api/shared/${t}`, undefined, '')).status).toBe(200);
    expect((await req('GET', `/api/shared/${token}/data?period=last_7_days`, undefined, '')).status).toBe(200);
  });
});

describe('a link stops working', () => {
  it('when it is revoked or expires', async () => {
    const created = await req('POST', '/api/dashboards/sales/links', { expires_days: 0 }, ana);
    const t = tokenOf(created.json.url);
    expect(created.json.expires_at).toBeNull();
    expect((await req('GET', `/api/shared/${t}`, undefined, '')).status).toBe(200);
    expect((await req('DELETE', `/api/dashboards/sales/links/${created.json.prefix}`, undefined, ana)).status).toBe(200);
    expect((await req('GET', `/api/shared/${t}`, undefined, '')).status).toBe(404);
    expect((await req('DELETE', `/api/dashboards/sales/links/${created.json.prefix}`, undefined, ana)).status).toBe(404);

    await world.db.query("UPDATE share_links SET expires_at = now() - interval '1 minute' WHERE prefix = $1", [tokenOf(`/s/${token}`).slice(0, 11)]);
    expect((await req('GET', `/api/shared/${token}`, undefined, '')).status).toBe(404);
    const statuses = (await req('GET', '/api/dashboards/sales/links', undefined, ana)).json.links.map((l: { status: string }) => l.status);
    expect(statuses).toEqual(expect.arrayContaining(['revoked', 'expired', 'active']));
  });

  it('while its organization turns links off, while the dashboard is archived, and once its author leaves the team', async () => {
    const created = await req('POST', '/api/dashboards/sales/links', { expires_days: 90 }, ana);
    const t = tokenOf(created.json.url);
    expect((await req('PUT', '/api/admin/orgs/demo/share-links', { enabled: false }, ana)).status).toBe(404);
    const { addOrganizationAdmin } = await import('../src/access.js');
    await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
    expect((await req('PUT', '/api/admin/orgs/demo/share-links', { enabled: false }, ana)).status).toBe(200);
    expect((await req('GET', '/api/admin/orgs/demo', undefined, ana)).json).toMatchObject({ share_links: false });
    expect((await req('GET', `/api/shared/${t}`, undefined, '')).status).toBe(404);
    expect(await req('POST', '/api/dashboards/sales/links', { expires_days: 7 }, ana)).toMatchObject({ status: 403, json: { code: 'share.disabled' } });
    expect((await req('PUT', '/api/admin/orgs/demo/share-links', { enabled: true }, ana)).status).toBe(200);
    expect((await req('GET', `/api/shared/${t}`, undefined, '')).status).toBe(200);

    expect((await req('POST', '/api/dashboards/sales/archive', undefined, ana)).status).toBe(200);
    expect((await req('GET', `/api/shared/${t}`, undefined, '')).status).toBe(404);
    expect((await req('POST', '/api/dashboards/sales/restore', undefined, ana)).status).toBe(200);
    expect((await req('GET', `/api/shared/${t}`, undefined, '')).status).toBe(200);

    // Luis, made an editor, shares it; once he leaves the team his link stops working.
    expect((await req('PATCH', '/api/admin/teams/demo/spain/members/luis@demo.com', { role: 'editor' }, ana)).status).toBe(200);
    const his = tokenOf((await req('POST', '/api/dashboards/sales/links', { expires_days: 7 }, luis)).json.url);
    expect((await req('GET', `/api/shared/${his}`, undefined, '')).status).toBe(200);
    expect((await req('DELETE', '/api/admin/teams/demo/spain/members/luis@demo.com', undefined, ana)).status).toBe(200);
    expect((await req('GET', `/api/shared/${his}`, undefined, '')).status).toBe(404);

    const log = await req('GET', '/api/admin/orgs/demo/audit', undefined, ana);
    const actions = log.json.entries.map((e: { action: string }) => e.action);
    for (const a of ['share.create', 'share.revoke', 'org.share_links']) expect(actions).toContain(a);
  });

  it('when revoked while the dashboard is archived, and stays closed once it is restored', async () => {
    const created = await req('POST', '/api/dashboards/sales/links', { expires_days: 7 }, ana);
    const t = tokenOf(created.json.url);
    expect((await req('POST', '/api/dashboards/sales/archive', undefined, ana)).status).toBe(200);
    // Its links are listed and revoked; no new one is made.
    const listed = await req('GET', '/api/dashboards/sales/links', undefined, ana);
    expect(listed.status).toBe(200);
    expect(listed.json.links.map((l: { prefix: string }) => l.prefix)).toContain(created.json.prefix);
    expect((await req('DELETE', `/api/dashboards/sales/links/${created.json.prefix}`, undefined, ana)).status).toBe(200);
    expect(await req('POST', '/api/dashboards/sales/links', { expires_days: 7 }, ana)).toMatchObject({ status: 400, json: { code: 'dashboard.archived' } });
    expect((await req('POST', '/api/dashboards/sales/restore', undefined, ana)).status).toBe(200);
    expect((await req('GET', `/api/shared/${t}`, undefined, '')).status).toBe(404);
  });
});

describe('a link of someone who can no longer edit its dashboard, and links long closed', () => {
  it('stops while its author cannot edit the dashboard, says so in the list, and opens again once they can', async () => {
    const { setMember } = await import('../src/admin.js');
    await setMember(world.db, { team: 'demo/spain', email: 'luis@demo.com', role: 'editor' });
    const his = await signIn('luis@demo.com');
    const created = await req('POST', '/api/dashboards/sales/links', { expires_days: 7 }, his);
    expect(created.status).toBe(200);
    const t = tokenOf(created.json.url);
    expect((await req('GET', `/api/shared/${t}`, undefined, '')).status).toBe(200);
    const statusOf = async () =>
      (await req('GET', '/api/dashboards/sales/links', undefined, ana)).json.links.find((l: { prefix: string }) => l.prefix === created.json.prefix)?.status;
    expect(await statusOf()).toBe('active');
    // Made a viewer, Luis no longer edits the team's dashboards: nor does he share them.
    expect((await req('PATCH', '/api/admin/teams/demo/spain/members/luis@demo.com', { role: 'viewer' }, ana)).status).toBe(200);
    expect(await req('GET', `/api/shared/${t}`, undefined, '')).toMatchObject({ status: 404, json: { code: 'share.gone' } });
    expect((await req('GET', `/api/shared/${t}/data`, undefined, '')).status).toBe(404);
    expect(await statusOf()).toBe('stopped');
    // An editor again, his link opens again: it was stopped, not revoked.
    expect((await req('PATCH', '/api/admin/teams/demo/spain/members/luis@demo.com', { role: 'editor' }, ana)).status).toBe(200);
    expect((await req('GET', `/api/shared/${t}`, undefined, '')).status).toBe(200);
    expect(await statusOf()).toBe('active');
  });

  it('refuses a password too long to ever be typed in, and calls a long guess wrong rather than locked', async () => {
    const long = 'p'.repeat(1025);
    expect(await req('POST', '/api/dashboards/sales/links', { expires_days: 7, password: long }, ana)).toMatchObject({
      status: 400,
      json: { code: 'share.password_long', params: { p1: 1024 } },
    });
    expect((await req('POST', '/api/dashboards/sales/links', { expires_days: 7, password: 'p'.repeat(1024) }, ana)).status).toBe(200);
    const t = tokenOf((await req('POST', '/api/dashboards/sales/links', { expires_days: 7, password: 'correct horse' }, ana)).json.url);
    expect(await req('POST', `/api/shared/${t}/unlock`, { password: long }, '')).toMatchObject({ status: 400, json: { code: 'share.wrong_password' } });
    expect((await req('POST', `/api/shared/${t}/unlock`, { password: 'correct horse' }, '')).status).toBe(200);
  });

  it('lists a revoked or expired link for a month, and then housekeeping deletes it', async () => {
    const make = async () => (await req('POST', '/api/dashboards/sales/links', { expires_days: 7 }, ana)).json.prefix as string;
    const [revokedLong, expiredLong, revokedLately, open] = [await make(), await make(), await make(), await make()];
    await world.db.query("UPDATE share_links SET revoked_at = now() - interval '31 days' WHERE prefix = $1", [revokedLong]);
    await world.db.query("UPDATE share_links SET expires_at = now() - interval '40 days' WHERE prefix = $1", [expiredLong]);
    await world.db.query("UPDATE share_links SET revoked_at = now() - interval '5 days' WHERE prefix = $1", [revokedLately]);
    const listed = (await req('GET', '/api/dashboards/sales/links', undefined, ana)).json.links.map((l: { prefix: string }) => l.prefix);
    expect(listed).toEqual(expect.arrayContaining([revokedLately, open]));
    expect(listed).not.toContain(revokedLong);
    expect(listed).not.toContain(expiredLong);

    const { sweep } = await import('../src/housekeeping.js');
    expect((await sweep(world.db))['share_links']).toBeGreaterThanOrEqual(2);
    const kept = (await world.db.query<{ prefix: string }>('SELECT prefix FROM share_links')).map((r) => r.prefix);
    expect(kept).toEqual(expect.arrayContaining([revokedLately, open]));
    expect(kept).not.toContain(revokedLong);
    expect(kept).not.toContain(expiredLong);
  });
});
