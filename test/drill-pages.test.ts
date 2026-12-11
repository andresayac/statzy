import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/** A detail list of many rows: read once, shown a page at a time, and its cut said in the list and in its download's name. */

let world: World;
let app: Hono;
const ana = new TestClient(() => app);
const MANY = 6_000;

beforeAll(async () => {
  world = await buildWorld({ rows: () => Array.from({ length: MANY }, (_, i) => [`lead_${i}`, i]) });
  const who = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, who).saveDataset({ name: 'leads', sql: 'SELECT campaign, count() AS sales FROM orders GROUP BY campaign', parameters: [] });
  await new Dashboards(world.services, who).save({
    name: 'leads',
    source: 'mcp',
    doc: {
      title: 'Leads',
      data: { all: { dataset: 'leads' } },
      drill: { list: { dataset: 'leads', label: 'Every lead', inputs: [] } },
      html: '<section data-block="A"><pt-table data="all" drill="list" drill-row="campaign" drill-cells="sales:all"></pt-table></section>',
    },
  });
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await ana.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
  await ana.req('POST', '/api/me/team', { team: 'demo/spain' });
});

afterAll(async () => {
  await world?.db.close();
});

describe('a detail list of many rows', () => {
  it('reads them once and serves a page at a time, saying the data has more', async () => {
    world.calls.length = 0;
    const first = await ana.req('GET', '/api/dashboards/leads/drill/list?version=draft');
    expect(first.json).toMatchObject({ label: 'Every lead', offset: 0, total: 5000, truncated: true });
    expect(first.json.rows).toHaveLength(100);
    expect(first.json.rows[0]).toEqual(['lead_0', 0]);
    const later = await ana.req('GET', '/api/dashboards/leads/drill/list?version=draft&page.offset=4900&page.limit=500');
    expect(later.json.rows).toHaveLength(100);
    expect(later.json.rows[0]).toEqual(['lead_4900', 4900]);
    // Past the end: the last page there is; a page too big: at most 500.
    expect((await ana.req('GET', '/api/dashboards/leads/drill/list?version=draft&page.offset=99999')).json.offset).toBe(4999);
    expect((await ana.req('GET', '/api/dashboards/leads/drill/list?version=draft&page.limit=5000')).json.rows).toHaveLength(500);
    // offset and limit are names a filter may have: its values, never the paging.
    const named = await ana.req('GET', '/api/dashboards/leads/drill/list?version=draft&offset=4900&limit=5');
    expect(named.json).toMatchObject({ offset: 0 });
    expect(named.json.rows).toHaveLength(100);
    // Every page, and the download, come from one query.
    const csv = await ana.req('GET', '/api/dashboards/leads/drill/list/csv?version=draft');
    expect(world.calls).toHaveLength(1);
    expect(csv.headers.get('x-truncated')).toBe('1');
    expect(csv.headers.get('content-disposition')).toMatch(/filename="leads-Every-lead-first-5000-rows-\d{4}-\d{2}-\d{2}\.csv"/);
    expect(csv.text.trim().split('\r\n')).toHaveLength(5001);
  });

  it('names a data source’s download cut at the rows a page reads', async () => {
    const csv = await ana.req('GET', '/api/dashboards/leads/csv/all?version=draft');
    expect(csv.headers.get('content-disposition')).toMatch(/first-5000-rows/);
  });
});
