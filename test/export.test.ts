import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';

/**
 * A data source's every row as CSV (?all=1): past the 5,000 rows a page reads, up to the connection's own limit,
 * written as the rows come, and left in the activity log.
 */

const MANY = 12_000;

describe('a whole export', () => {
  let world: World;
  let app: Hono;
  let cookie = '';
  const req = async (path: string) => {
    const res = await app.request(`http://localhost${path}`, { headers: { host: 'localhost', ...(cookie ? { cookie } : {}) } });
    return res;
  };
  beforeAll(async () => {
    world = await buildWorld({ rows: () => Array.from({ length: MANY }, (_, i) => [`campaign_${i}`, i]) });
    const ana = (await authenticate(world.db, world.tokens.anaSpain))!;
    await new Workspace(world.services, ana).saveDataset(DATASET);
    await new Dashboards(world.services, ana).save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
    app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
    for (const [path, body] of [
      ['/api/auth/login', { email: 'ana@demo.com', password: PASSWORD }],
      ['/api/me/team', { team: 'demo/spain' }],
    ] as const) {
      const res = await app.request(`http://localhost${path}`, {
        method: 'POST',
        headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0]!;
    }
  });
  afterAll(async () => {
    await world?.db.close();
  });

  it('writes every row the connection allows, says where it stopped, and is in the activity log', async () => {
    // What the page read: its first 5,000 rows, and the name says so.
    const page = await req('/api/dashboards/sales/csv/sales?version=draft');
    expect(page.headers.get('x-truncated')).toBe('1');
    expect((await page.text()).trim().split('\r\n')).toHaveLength(1 + 5_000);

    world.calls.length = 0;
    const all = await req('/api/dashboards/sales/csv/sales?version=draft&all=1');
    expect(all.status).toBe(200);
    expect(all.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(all.headers.get('content-disposition')).toMatch(/filename="sales-sales-all-rows-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = (await all.text()).replace(/^﻿/, '').trimEnd().split('\r\n');
    // The connection reads 10,000 rows at most: the file says so on its last line.
    expect(lines[0]).toBe('campaign,sales');
    expect(lines[1]).toBe('campaign_0,0');
    expect(lines).toHaveLength(1 + 10_000 + 1);
    expect(lines.at(-1)).toBe('Only the first 10000 rows: the data has more.');
    // Not from the page's cache: a query of its own, asked for the connection's most.
    expect(world.calls).toHaveLength(1);
    expect(world.calls[0]!.options.maxRows).toBe(10_000);
    const logged = await world.db.query<{ action: string; target: string; details: { source: string; rows: number; truncated: boolean } }>(
      "SELECT action, target, details FROM audit_log WHERE action = 'dashboard.export'",
    );
    expect(logged).toEqual([{ action: 'dashboard.export', target: 'sales', details: { source: 'sales', rows: 10_000, truncated: true } }]);
    const queries = await world.db.query<{ source: string; row_count: number }>("SELECT source, row_count FROM query_log WHERE source = 'export'");
    expect(queries).toEqual([{ source: 'export', row_count: 10_000 }]);
  });

  it('answers a source the page does not have, or a dashboard the person cannot see, as an error', async () => {
    expect((await req('/api/dashboards/sales/csv/nope?version=draft&all=1')).status).toBe(404);
    expect((await req('/api/dashboards/nobody/csv/sales?all=1')).status).toBe(404);
  });
});
