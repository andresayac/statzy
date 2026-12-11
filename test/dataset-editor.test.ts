import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/** Datasets written and fixed by hand in the web app: the same checks and versions as the assistant's tools. */

let world: World;
let app: Hono;
const ana = new TestClient(() => app);
const luis = new TestClient(() => app);

const signIn = async (client: TestClient, email: string, team: string) => {
  expect((await client.req('POST', '/api/auth/login', { email, password: PASSWORD })).status).toBe(200);
  expect((await client.req('POST', '/api/me/team', { team })).status).toBe(200);
};

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await signIn(ana, 'ana@demo.com', 'demo/spain');
  await signIn(luis, 'luis@demo.com', 'demo/spain');
});

afterAll(async () => {
  await world?.db.close();
});

describe('the dataset editor', () => {
  it('tries a query and shows its first rows, without saving anything', async () => {
    const r = await ana.req('POST', '/api/datasets/preview', { sql: 'SELECT campaign, count() AS sales FROM orders GROUP BY campaign', max_rows: 3 });
    expect(r.status).toBe(200);
    expect(r.json.columns.map((c: { name: string }) => c.name)).toEqual(['campaign', 'sales']);
    expect(r.json.rows).toHaveLength(3);
    expect(r.json.truncated).toBe(true);
    expect(typeof r.json.elapsed_ms).toBe('number');
    expect((await ana.req('GET', '/api/data')).json.datasets).toEqual([]);
    // What was tried is in the query log, as the web's.
    const [log] = await world.db.query<{ source: string }>('SELECT source FROM query_log ORDER BY id DESC LIMIT 1');
    expect(log!.source).toBe('web');
  });

  it('refuses a query that changes data, and more rows than a preview shows', async () => {
    const write = await ana.req('POST', '/api/datasets/preview', { sql: 'DELETE FROM orders' });
    expect(write.status).toBe(400);
    expect(write.json.error).toBeTruthy();
    const many = await ana.req('POST', '/api/datasets/preview', { sql: 'SELECT 1', max_rows: 5000 });
    expect(many.status).toBe(400);
    expect(many.json).toMatchObject({ code: 'request.invalid', params: { p1: 'max_rows' } });
  });

  it('saves a new dataset, and a changed query as a new version that loses its certification', async () => {
    const created = await ana.req('PUT', `/api/datasets/${DATASET.name}`, { description: DATASET.description, sql: DATASET.sql, parameters: DATASET.parameters });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({ name: DATASET.name, status: 'created', version: 1, connection: 'replica' });
    expect(created.json.preview_rows.length).toBeGreaterThan(0);

    // A dashboard reads it; a lead certifies it.
    const who = (await authenticate(world.db, world.tokens.anaSpain))!;
    await new Dashboards(world.services, who).save({ name: 'sales', doc: sampleDashboard(), source: 'mcp' });
    expect((await ana.req('PUT', `/api/admin/teams/demo/spain/datasets/${DATASET.name}/certified`)).status).toBe(200);

    const detail = await ana.req('GET', `/api/datasets/${DATASET.name}`);
    expect(detail.json).toMatchObject({ name: DATASET.name, sql: DATASET.sql, version: 1, certified: true, can_edit: true, used_by: [{ name: 'sales' }] });

    const changed = await ana.req('PUT', `/api/datasets/${DATASET.name}`, { description: DATASET.description, sql: `${DATASET.sql} ORDER BY sales DESC`, parameters: DATASET.parameters });
    expect(changed.status).toBe(200);
    expect(changed.json).toMatchObject({ status: 'updated', version: 2, certified: false });
    expect(changed.json.note).toContain('certified');

    // The same query again adds no version.
    const again = await ana.req('PUT', `/api/datasets/${DATASET.name}`, { description: 'Sales per campaign.', sql: `${DATASET.sql} ORDER BY sales DESC`, parameters: DATASET.parameters });
    expect(again.json.version).toBe(2);

    // The "New dataset" form saves only a new one: a name the team has is refused, and that dataset stays as it was.
    const over = await ana.req('PUT', `/api/datasets/${DATASET.name}`, { description: 'Replaced', sql: 'SELECT 1 AS n', create: true });
    expect(over.status).toBe(400);
    expect(over.json).toMatchObject({ code: 'dataset.exists', params: { p1: DATASET.name } });
    expect((await ana.req('GET', `/api/datasets/${DATASET.name}`)).json).toMatchObject({ version: 2, description: 'Sales per campaign.' });
    const fresh = await ana.req('PUT', '/api/datasets/one_more', { description: '', sql: 'SELECT 1 AS n', create: true });
    expect(fresh.json).toMatchObject({ status: 'created', version: 1 });
  });

  it('says what is wrong with a dataset before saving it', async () => {
    const noDefault = await ana.req('PUT', '/api/datasets/by_day', { sql: 'SELECT day FROM orders WHERE day >= {from:Date}', parameters: [{ name: 'from', type: 'date' }] });
    expect(noDefault.status).toBe(400);
    expect(noDefault.json.error).toContain('default');
    const badName = await ana.req('PUT', '/api/datasets/Bad-Name', { sql: 'SELECT 1' });
    expect(badName.status).toBe(400);
    const badParam = await ana.req('PUT', '/api/datasets/by_day', { sql: 'SELECT 1', parameters: [{ name: 'from', type: 'month' }] });
    expect(badParam.json).toMatchObject({ code: 'request.invalid' });
  });

  it('lets a viewer read datasets, not try or change them', async () => {
    const data = await luis.req('GET', '/api/data');
    expect(data.json).toMatchObject({ can_edit: false, can_manage: false });
    expect((await luis.req('GET', `/api/datasets/${DATASET.name}`)).json).toMatchObject({ can_edit: false, version: 2 });
    const tried = await luis.req('POST', '/api/datasets/preview', { sql: 'SELECT 1' });
    expect(tried.status).toBe(403);
    expect(tried.json.code).toBe('dataset.viewer');
    expect((await luis.req('PUT', `/api/datasets/${DATASET.name}`, { sql: 'SELECT 1' })).status).toBe(403);
    expect((await ana.req('GET', '/api/data')).json).toMatchObject({ can_edit: true, can_manage: true });
  });
});
