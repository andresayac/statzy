import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { issueToken } from '../src/admin.js';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';

/**
 * The read API (/api/v1): a token made for it, never an MCP one or a session; a team's datasets and
 * dashboards with the person's permissions, through the same results as the web app.
 */

let world: World;
let app: Hono;
let apiToken = '';
let mcpToken = '';

const call = (path: string, init: { token?: string; method?: string; cookie?: string } = {}) =>
  app.request(`http://localhost${path}`, {
    method: init.method ?? 'GET',
    headers: { host: 'localhost', ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...(init.cookie ? { cookie: init.cookie } : {}) },
  });

beforeAll(async () => {
  world = await buildWorld();
  const ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, ana).saveDataset(DATASET);
  const boards = new Dashboards(world.services, ana);
  const saved = await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
  await boards.publish('sales', 'team', saved.version);
  apiToken = (await issueToken(world.db, { userId: ana.userId, teamId: ana.teamId, name: 'Sheet', scope: 'api' })).token;
  mcpToken = (await issueToken(world.db, { userId: ana.userId, teamId: ana.teamId, name: 'Claude' })).token;
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
});
afterAll(async () => {
  await world?.db.close();
});

describe('the read API', () => {
  it('answers only a token made for it: never an MCP token, a session, or nothing', async () => {
    expect((await call('/api/v1/datasets')).status).toBe(401);
    const mcp = await call('/api/v1/datasets', { token: mcpToken });
    expect(mcp.status).toBe(401);
    expect(mcp.headers.get('www-authenticate')).toBe('Bearer realm="statzy-api"');
    expect(((await mcp.json()) as { code: string }).code).toBe('api.token');
    // A session's cookie opens nothing here.
    const login = await app.request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ana@demo.com', password: PASSWORD }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    expect((await call('/api/v1/datasets', { cookie })).status).toBe(401);
    // And the API's token opens nothing of MCP.
    expect((await app.request('http://localhost/mcp', { method: 'POST', headers: { host: 'localhost', authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
  });

  it('lists the team’s datasets with their parameters and columns, and gives a dataset’s rows', async () => {
    const list = (await (await call('/api/v1/datasets', { token: apiToken })).json()) as { datasets: { name: string; parameters: { name: string; type: string }[] }[] };
    expect(list.datasets.map((d) => d.name)).toEqual(['sales_by_campaign']);
    expect(list.datasets[0]!.parameters).toEqual([{ name: 'from', type: 'date', default: '2026-11-01' }]);

    world.calls.length = 0;
    const rows = await call('/api/v1/datasets/sales_by_campaign/rows?from=2026-10-01', { token: apiToken });
    expect(rows.status).toBe(200);
    const body = (await rows.json()) as { columns: { name: string }[]; rows: unknown[][]; truncated: boolean; loaded_at: string };
    expect(body.columns.map((c) => c.name)).toEqual(['campaign', 'sales']);
    expect(body.rows).toHaveLength(7);
    expect(body.truncated).toBe(false);
    expect(world.calls.at(-1)!.options.params).toEqual({ from: '2026-10-01' });
    const logged = await world.db.query<{ source: string }>("SELECT source FROM query_log WHERE source = 'api'");
    expect(logged).toHaveLength(1);

    const csv = await call('/api/v1/datasets/sales_by_campaign/rows?format=csv', { token: apiToken });
    expect(csv.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect((await csv.text()).replace(/^﻿/, '').split('\r\n')[0]).toBe('campaign,sales');

    const unknown = await call('/api/v1/datasets/sales_by_campaign/rows?until=2026-12-01', { token: apiToken });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { code: string }).code).toBe('api.unknown_parameter');
    expect((await call('/api/v1/datasets/nope/rows', { token: apiToken })).status).toBe(404);
    expect(((await (await call('/api/v1/datasets/sales_by_campaign/rows?format=docx', { token: apiToken })).json()) as { code: string }).code).toBe('format.unknown');
  });

  it('lists the dashboards the person sees, gives their data with filters, and reads it again on asking', async () => {
    const list = (await (await call('/api/v1/dashboards', { token: apiToken })).json()) as { dashboards: { name: string; published: boolean }[] };
    expect(list.dashboards).toEqual([expect.objectContaining({ name: 'sales', title: 'Sales', published: true })]);
    const data = (await (await call('/api/v1/dashboards/sales/data?period=last_7_days', { token: apiToken })).json()) as {
      filters: Record<string, { preset: string }>;
      data: Record<string, { rows: unknown[][] }>;
    };
    expect(data.filters['period']!.preset).toBe('last_7_days');
    expect(data.data['sales']!.rows).toHaveLength(7);

    world.calls.length = 0;
    // A script posts without an Origin: the API takes it, it holds a token, not a session.
    const refreshed = await call('/api/v1/dashboards/sales/refresh', { token: apiToken, method: 'POST' });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({ dashboard: 'sales', sources: 1, failed: [] });
    expect(world.calls).toHaveLength(1);
    expect((await call('/api/v1/dashboards/nope/data', { token: apiToken })).status).toBe(404);
    // Without a browser on the server, no PDF: said so.
    const pdf = await call('/api/v1/dashboards/sales/pdf', { token: apiToken });
    expect(pdf.status).toBe(503);
  });

  it('describes itself in OpenAPI, for anyone', async () => {
    const res = await call('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    const doc = (await res.json()) as { openapi: string; servers: { url: string }[]; paths: Record<string, unknown> };
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.servers[0]!.url).toBe('http://127.0.0.1:4000/api/v1');
    expect(Object.keys(doc.paths)).toEqual(['/datasets', '/datasets/{name}/rows', '/dashboards', '/dashboards/{name}/data', '/dashboards/{name}/pdf', '/dashboards/{name}/refresh']);
  });
});
