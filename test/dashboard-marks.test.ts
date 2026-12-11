import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { commentMail } from '../src/dashboards/comment-mail.js';
import { Dashboards } from '../src/dashboards/service.js';
import { MAX_VIEWS, viewQuery } from '../src/dashboards/views.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/** What a person keeps of the dashboards they read: favourites, and the ones opened last, with their account. */

let world: World;
let app: Hono;
const ana = new TestClient(() => app);
const luis = new TestClient(() => app);

const signIn = async (client: TestClient, email: string) => {
  await client.req('POST', '/api/auth/login', { email, password: PASSWORD });
  await client.req('POST', '/api/me/team', { team: 'demo/spain' });
};

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  const who = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, who).saveDataset(DATASET);
  const dashboards = new Dashboards(world.services, who);
  for (const name of ['sales', 'costs', 'private-notes']) {
    await dashboards.save({ name, doc: { ...sampleDashboard(), title: name }, source: 'mcp' });
  }
  for (const name of ['sales', 'costs']) await dashboards.publish(name, 'team', (await dashboards.get(name, 'draft')).draft_version);
  await signIn(ana, 'ana@demo.com');
  await signIn(luis, 'luis@demo.com');
});

afterAll(async () => {
  await world?.db.close();
});

describe('marks on dashboards', () => {
  it('keeps the dashboards a person opened, newest first, and counts a visit once in half an hour', async () => {
    // Loaded to copy its look, or to pin an answer to it: not a read.
    await luis.req('GET', '/api/dashboards/costs');
    expect((await luis.req('GET', '/api/recent-dashboards')).json.dashboards).toEqual([]);
    await luis.req('GET', '/api/dashboards/sales?open=1');
    await luis.req('GET', '/api/dashboards/costs?open=1');
    await luis.req('GET', '/api/dashboards/costs?open=1');
    const recent = await luis.req('GET', '/api/recent-dashboards');
    expect(recent.json.dashboards.map((d: { name: string }) => d.name)).toEqual(['costs', 'sales']);
    const [costs] = await world.db.query<{ opens: number }>(
      `SELECT m.opens FROM dashboard_marks m JOIN dashboards d ON d.id = m.dashboard_id JOIN users u ON u.id = m.user_id WHERE d.slug = 'costs' AND u.email = 'luis@demo.com'`,
    );
    expect(costs!.opens).toBe(1);
    // Each person has their own.
    expect((await ana.req('GET', '/api/recent-dashboards')).json.dashboards).toEqual([]);
    // One they cannot see is not opened, nor kept.
    expect((await luis.req('GET', '/api/dashboards/private-notes?open=1')).status).toBe(404);
    expect((await luis.req('GET', '/api/recent-dashboards')).json.dashboards).toHaveLength(2);
  });

  it('keeps favourites, shown in the list and as a scope of their own', async () => {
    expect((await luis.req('PUT', '/api/dashboards/sales/favourite')).json).toEqual({ favourite: true });
    const all = await luis.req('GET', '/api/dashboards');
    expect(all.json.dashboards.find((d: { name: string }) => d.name === 'sales')).toMatchObject({ favourite: true });
    expect(all.json.dashboards.find((d: { name: string }) => d.name === 'costs')).toMatchObject({ favourite: false });
    const favourites = await luis.req('GET', '/api/dashboards?scope=favourites');
    expect(favourites.json.dashboards.map((d: { name: string }) => d.name)).toEqual(['sales']);
    expect((await ana.req('GET', '/api/dashboards?scope=favourites')).json.dashboards).toEqual([]);
    expect((await luis.req('DELETE', '/api/dashboards/sales/favourite')).json).toEqual({ favourite: false });
    expect((await luis.req('GET', '/api/dashboards?scope=favourites')).json.dashboards).toEqual([]);
    expect((await luis.req('PUT', '/api/dashboards/private-notes/favourite')).status).toBe(404);
  });
});

describe('saved views', () => {
  it('keeps a person’s filters under a name, one of them by default, and only the filters and the tab', async () => {
    const saved = await luis.req('POST', '/api/dashboards/sales/views', { name: '  Last week ', query: 'period=last_7_days&version=draft&tab=detail&format=csv', default: true });
    expect(saved.json).toMatchObject({ name: 'Last week', query: 'period=last_7_days&tab=detail', is_default: true, shared: false });
    // The same name again replaces it; another view by default takes over.
    await luis.req('POST', '/api/dashboards/sales/views', { name: 'Last week', query: 'period=last_7_days' });
    const north = await luis.req('POST', '/api/dashboards/sales/views', { name: 'North', query: 'region=North', default: true });
    const list = (await luis.req('GET', '/api/dashboards/sales/views')).json.views;
    expect(list.map((v: { name: string; is_default: boolean; mine: boolean }) => [v.name, v.is_default, v.mine])).toEqual([
      ['Last week', false, true],
      ['North', true, true],
    ]);
    // Others do not see them.
    expect((await ana.req('GET', '/api/dashboards/sales/views')).json.views).toEqual([]);
    // Renamed, then deleted.
    expect((await luis.req('PATCH', `/api/dashboards/sales/views/${north.json.id}`, { name: 'North region' })).json).toMatchObject({ name: 'North region', is_default: true });
    expect((await luis.req('PATCH', `/api/dashboards/sales/views/${north.json.id}`, { name: 'Last week' })).json).toMatchObject({ code: 'view.name_taken' });
    expect((await luis.req('DELETE', `/api/dashboards/sales/views/${north.json.id}`)).json).toEqual({ ok: true });
    expect((await luis.req('GET', '/api/dashboards/sales/views')).json.views).toHaveLength(1);
  });

  it('lets an editor share a view with everyone who sees the dashboard; only its owner changes it', async () => {
    const refused = await luis.req('POST', '/api/dashboards/sales/views', { name: 'Mine for all', query: 'region=South', shared: true });
    expect(refused.status).toBe(403);
    expect(refused.json.code).toBe('view.share_editors');
    const shared = await ana.req('POST', '/api/dashboards/sales/views', { name: 'Team view', query: 'region=South', shared: true, default: true });
    const seen = (await luis.req('GET', '/api/dashboards/sales/views')).json.views.find((v: { name: string }) => v.name === 'Team view');
    // Someone else's default is not theirs.
    expect(seen).toMatchObject({ mine: false, shared: true, is_default: false, owner: 'Ana', query: 'region=South' });
    expect((await luis.req('DELETE', `/api/dashboards/sales/views/${shared.json.id}`)).status).toBe(404);
    // Not on a dashboard they cannot see.
    expect((await luis.req('GET', '/api/dashboards/private-notes/views')).status).toBe(404);
  });
});

describe('the limits of views and comment emails', () => {
  it('keeps at most 60 filters of an address, each of a sensible length, and refuses a view too long to keep', () => {
    const many = Array.from({ length: 70 }, (_, i) => `f${i}=${i}`).join('&');
    expect(new URLSearchParams(viewQuery(many)).size).toBe(60);
    expect(viewQuery(`a=1&${'k'.repeat(81)}=2&b=${'v'.repeat(501)}&format=csv&tab=t`)).toBe('a=1&tab=t');
    const long = Array.from({ length: 20 }, (_, i) => `f${i}=${'x'.repeat(250)}`).join('&');
    expect(() => viewQuery(long)).toThrow(expect.objectContaining({ code: 'view.too_long' }));
  });

  it('keeps 30 views of a dashboard per person', async () => {
    for (let i = (await luis.req('GET', '/api/dashboards/sales/views')).json.views.filter((v: { mine: boolean }) => v.mine).length; i < MAX_VIEWS; i++) {
      expect((await luis.req('POST', '/api/dashboards/sales/views', { name: `View ${i}`, query: `n=${i}` })).status).toBe(200);
    }
    expect((await luis.req('POST', '/api/dashboards/sales/views', { name: 'One more', query: 'n=x' })).json).toMatchObject({ code: 'view.too_many', params: { p1: MAX_VIEWS } });
    // The same name replaces one, so it is not one more.
    expect((await luis.req('POST', '/api/dashboards/sales/views', { name: 'View 3', query: 'n=y' })).status).toBe(200);
  });

  it('quotes up to 600 characters of a comment in its email', () => {
    const mail = commentMail({ to: 'a@b.c', why: 'mention', author: 'Ana', dashboard: 'Sales', block: 'Summary', body: 'x'.repeat(700), url: 'https://x/d/s', language: 'en' });
    expect(mail.text).toContain(`${'x'.repeat(600)}…`);
    expect(mail.text).not.toContain('x'.repeat(601));
  });
});
