import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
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
    await luis.req('GET', '/api/dashboards/sales');
    await luis.req('GET', '/api/dashboards/costs');
    await luis.req('GET', '/api/dashboards/costs');
    const recent = await luis.req('GET', '/api/recent-dashboards');
    expect(recent.json.dashboards.map((d: { name: string }) => d.name)).toEqual(['costs', 'sales']);
    const [costs] = await world.db.query<{ opens: number }>(
      `SELECT m.opens FROM dashboard_marks m JOIN dashboards d ON d.id = m.dashboard_id JOIN users u ON u.id = m.user_id WHERE d.slug = 'costs' AND u.email = 'luis@demo.com'`,
    );
    expect(costs!.opens).toBe(1);
    // Each person has their own.
    expect((await ana.req('GET', '/api/recent-dashboards')).json.dashboards).toEqual([]);
    // One they cannot see is not opened, nor kept.
    expect((await luis.req('GET', '/api/dashboards/private-notes')).status).toBe(404);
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
