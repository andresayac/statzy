import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import { deleteDataset } from '../src/catalog.js';
import { Dashboards } from '../src/dashboards/service.js';
import { certifyMetric, deleteMetric, listMetrics, metricMismatches, metricOf, previewMetric, saveMetric } from '../src/metric-catalog.js';
import { MemoryResults } from '../src/results.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * The team's catalog of metrics (FEAT-15): a named figure said once on a dataset, drafted by a person or the
 * assistant, certified by a lead for the dataset version it reads; dashboards are warned when a key figure
 * labelled like a metric reads something else. Ana leads demo/spain, Luis is a viewer there; Eva edits
 * demo/colombia. The stand-in database answers campaigns 0 to 6 with sales 0 to 60.
 */

let world: World;
let app: Hono;
let ana: Principal;
let luis: Principal;
let base = '';
let stopServer: () => Promise<void> = async () => undefined;
const lead = new TestClient(() => app);
const viewer = new TestClient(() => app);

const revenue = (over: Record<string, unknown> = {}) => ({
  name: 'revenue',
  title: 'Revenue',
  definition: 'Sales of every campaign, returns excluded.',
  dataset: DATASET.name,
  column: 'sales',
  aggregate: 'sum',
  synonyms: ['Sales', 'sales', 'Revenue', ' Turnover '],
  format: 'num',
  better: 'up',
  ...over,
});

beforeAll(async () => {
  world = await buildWorld();
  world.services = { ...world.services, results: new MemoryResults() };
  const made = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' });
  app = made.app as unknown as Hono;
  const server = serve({ fetch: made.app.fetch, hostname: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stopServer = async () => {
    await made.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  luis = (await authenticate(world.db, world.tokens.luisSpain))!;
  await new Workspace(world.services, ana).saveDataset(DATASET);
  await new Workspace(world.services, ana).saveDataset({ ...DATASET, name: 'other_sales', description: 'Another reading.' });
  for (const [client, email] of [
    [lead, 'ana@demo.com'],
    [viewer, 'luis@demo.com'],
  ] as const) {
    await client.req('POST', '/api/auth/login', { email, password: PASSWORD });
    await client.req('POST', '/api/me/team', { team: 'demo/spain' });
  }
});

afterAll(async () => {
  await stopServer();
  await world?.files.closeAll();
  await world?.db.close();
});

describe('a metric', () => {
  it('is said on a dataset of the team, with columns it gives, a condition and a format that read', async () => {
    const bad = async (over: Record<string, unknown>) => saveMetric(world.db, ana, revenue(over)).catch((err: { code?: string }) => err.code);
    expect(await bad({ dataset: 'nowhere' })).toBe('metric.no_dataset');
    expect(await bad({ column: 'amount' })).toBe('metric.no_column');
    expect(await bad({ column: null })).toBe('metric.column_needed');
    expect(await bad({ where: 'status is paid' })).toBe('metric.bad_where');
    expect(await bad({ where: "status == 'paid'" })).toBe('metric.no_column');
    expect(await bad({ format: 'euros' })).toBe('metric.bad_format');
    expect(await bad({ name: 'Revenue!' })).toBe('metric.invalid');
    await expect(saveMetric(world.db, luis, revenue())).rejects.toMatchObject({ code: 'metric.viewer' });
  });

  it('is saved as a draft, each other word once', async () => {
    const m = await saveMetric(world.db, ana, revenue());
    expect(m).toMatchObject({ name: 'revenue', title: 'Revenue', dataset: DATASET.name, column: 'sales', aggregate: 'sum', status: 'draft', by_assistant: false, updated_by: 'Ana' });
    expect(m.synonyms).toEqual(['Sales', 'Turnover']);
    // Counting rows needs no column.
    expect(await saveMetric(world.db, ana, { ...revenue(), name: 'campaigns', title: 'Campaigns', column: null, aggregate: 'count', synonyms: [] })).toMatchObject({ column: null, aggregate: 'count' });
  });

  it('is worked out as a key figure is, to check it before saving', async () => {
    expect(await previewMetric(world.services, ana, revenue())).toEqual({ value: 210, rows: 7, kept: 7, truncated: false });
    expect(await previewMetric(world.services, ana, revenue({ where: 'sales > 30' }))).toEqual({ value: 150, rows: 7, kept: 3, truncated: false });
    expect((await previewMetric(world.services, ana, revenue({ column: null, aggregate: 'count' }))).value).toBe(7);
  });

  it('is certified by a lead, for the version of its dataset it reads', async () => {
    const eva = (await authenticate(world.db, world.tokens.evaColombia))!;
    await expect(certifyMetric(world.db, eva, 'revenue', true)).rejects.toMatchObject({ code: 'metric.lead_only' });
    expect((await certifyMetric(world.db, ana, 'revenue', true)).status).toBe('certified');
    // Its words change and it stays certified; a change of its figure takes the certification away.
    expect((await saveMetric(world.db, ana, revenue({ definition: 'Sales, returns excluded.' }))).status).toBe('certified');
    expect((await saveMetric(world.db, ana, revenue({ where: 'sales > 0' }))).status).toBe('draft');
    await saveMetric(world.db, ana, revenue());
    await certifyMetric(world.db, ana, 'revenue', true);
  });

  it('certified on an older version of its dataset says so until a lead looks again', async () => {
    await new Workspace(world.services, ana).saveDataset({ ...DATASET, sql: `${DATASET.sql} ORDER BY campaign` });
    expect((await metricOf(world.db, ana.teamId, 'revenue')).status).toBe('stale');
    expect((await certifyMetric(world.db, ana, 'revenue', true)).status).toBe('certified');
  });

  it('certified, is changed by a lead only, and never by the assistant', async () => {
    const editor = { ...ana, role: 'editor' as const };
    await expect(saveMetric(world.db, editor, revenue({ title: 'Income' }))).rejects.toMatchObject({ code: 'metric.certified_lead' });
    await expect(saveMetric(world.db, ana, revenue({ title: 'Income' }), 'assistant')).rejects.toMatchObject({ code: 'metric.certified_assistant' });
  });

  it("drafted by the assistant, waits in the leads' bell", async () => {
    const eva = (await authenticate(world.db, world.tokens.evaColombia))!;
    await new Workspace(world.services, eva).saveDataset(DATASET);
    await saveMetric(world.db, eva, { ...revenue(), synonyms: [] }, 'assistant');
    expect((await metricOf(world.db, eva.teamId, 'revenue')).by_assistant).toBe(true);
    // Colombia has no lead: nobody is told. In Spain, Ana is.
    await saveMetric(world.db, { ...luis, role: 'editor' }, revenue({ name: 'top_sales', title: 'Top sales', aggregate: 'max', synonyms: [] }), 'assistant');
    const told = await world.db.query<{ kind: string; subject: Record<string, string> }>("SELECT kind, subject FROM notifications WHERE user_id = $1 AND kind = 'metric.proposed'", [ana.userId]);
    expect(told).toEqual([{ kind: 'metric.proposed', subject: expect.objectContaining({ metric: 'Top sales', href: '/data?tab=metrics&metric=top_sales' }) }]);
  });

  it('is deleted by a lead, or by whoever wrote a draft', async () => {
    const luisEditor = { ...luis, role: 'editor' as const };
    await saveMetric(world.db, luisEditor, revenue({ name: 'mine', title: 'Mine', synonyms: [] }));
    const someoneElse = { ...ana, userId: (await authenticate(world.db, world.tokens.evaColombia))!.userId, role: 'editor' as const };
    await expect(deleteMetric(world.db, someoneElse, 'mine')).rejects.toMatchObject({ code: 'metric.delete_forbidden' });
    expect(await deleteMetric(world.db, luisEditor, 'mine')).toEqual({ title: 'Mine' });
    await expect(deleteMetric(world.db, ana, 'mine')).rejects.toMatchObject({ code: 'metric.not_found' });
  });

  it('keeps its dataset from going', async () => {
    await expect(deleteDataset(world.db, ana.teamId, DATASET.name)).rejects.toMatchObject({ code: 'dataset.has_metrics' });
  });

  it('lists certified ones first', async () => {
    const list = await listMetrics(world.db, ana.teamId);
    expect(list[0]).toMatchObject({ name: 'revenue', status: 'certified' });
    expect(list.map((m) => m.name).sort()).toEqual(['campaigns', 'revenue', 'top_sales']);
  });
});

describe('dashboards and metrics', () => {
  it('a key figure labelled like a metric that reads something else is said when saving', async () => {
    const metrics = await listMetrics(world.db, ana.teamId);
    const page = (dataset: string, label: string, value = 'sales') => ({
      ...sampleDashboard(dataset),
      html: `<section data-block="A"><div class="kpis"><pt-kpi label="${label}" data="sales" value="${value}" aggregate="sum"></pt-kpi></div></section>`,
    });
    expect(metricMismatches(page(DATASET.name, 'Revenue'), metrics)).toEqual([]);
    expect(metricMismatches(page(DATASET.name, 'Turnover:'), metrics)).toEqual([]);
    expect(metricMismatches(page('other_sales', 'turnover'), metrics)).toEqual([expect.objectContaining({ label: 'turnover', reads: 'other_sales.sales' })]);
    expect(metricMismatches(page(DATASET.name, 'Revenue', 'campaign'), metrics)).toHaveLength(1);
    expect(metricMismatches(page('other_sales', 'Orders'), metrics)).toEqual([]);

    const saved = await new Dashboards(world.services, ana).save({ name: 'other-revenue', doc: page('other_sales', 'Revenue'), source: 'web' });
    expect(saved.warnings.join('\n')).toMatch(/The key figure "Revenue" reads other_sales\.sales, but the team's metric "Revenue" is sum of sales_by_campaign\.sales/);
  });

  it("a data source's card names the metrics said on its dataset", async () => {
    const boards = new Dashboards(world.services, ana);
    await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
    const info = await boards.sourceInfo('sales', 'draft', 'sales');
    expect(info.metrics.map((m) => m.title).sort()).toEqual(['Campaigns', 'Revenue', 'Top sales']);
    expect(info.metrics.find((m) => m.name === 'revenue')).toMatchObject({ column: 'sales', aggregate: 'sum', status: 'certified' });
  });
});

describe('the web API', () => {
  it('lists the metrics with what the person may do, and the datasets to say one on', async () => {
    const asLead = await lead.req('GET', '/api/metrics');
    expect(asLead.json).toMatchObject({ can_edit: true, can_certify: true });
    expect(asLead.json.datasets.map((d: { name: string }) => d.name)).toEqual(expect.arrayContaining([DATASET.name, 'other_sales']));
    expect(asLead.json.datasets[0].columns).toEqual([
      { name: 'campaign', type: 'String' },
      { name: 'sales', type: 'UInt64' },
    ]);
    expect((await viewer.req('GET', '/api/metrics')).json).toMatchObject({ can_edit: false, can_certify: false });
  });

  it('saves, previews, certifies and deletes, each in the activity log', async () => {
    const saved = await lead.req('POST', '/api/metrics', { ...revenue(), name: 'avg_sales', title: 'Average sales', aggregate: 'avg', synonyms: [] });
    expect(saved.json.metric).toMatchObject({ name: 'avg_sales', status: 'draft' });
    expect((await lead.req('POST', '/api/metrics/preview', { ...revenue(), aggregate: 'avg' })).json.preview).toMatchObject({ value: 30 });
    expect((await lead.req('POST', '/api/metrics/avg_sales/certify', { on: true })).json.metric.status).toBe('certified');
    expect((await lead.req('POST', '/api/metrics/avg_sales/certify', { on: false })).json.metric.status).toBe('draft');
    expect((await viewer.req('POST', '/api/metrics', revenue({ name: 'x' }))).json).toMatchObject({ code: 'metric.viewer' });
    expect((await lead.req('DELETE', '/api/metrics/avg_sales')).json).toEqual({ ok: true });
    const log = await world.db.query<{ action: string }>("SELECT action FROM audit_log WHERE target = 'avg_sales' ORDER BY id");
    expect(log.map((l) => l.action)).toEqual(['metric.save', 'metric.certify', 'metric.uncertify', 'metric.delete']);
  });
});

describe('the assistant', () => {
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${world.tokens.anaSpain}` } } }));
    try {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]?.text ?? '';
      return { isError: Boolean(result.isError), text, data: result.isError ? undefined : (JSON.parse(text) as Record<string, any>) }; // eslint-disable-line @typescript-eslint/no-explicit-any
    } finally {
      await client.close();
    }
  };

  it('sees the metrics in its workspace and reads their definitions', async () => {
    const ws = await call('get_workspace');
    expect(ws.data?.['metrics']).toEqual(expect.arrayContaining([{ name: 'revenue', title: 'Revenue', dataset: DATASET.name, certified: true }]));
    const one = await call('list_metrics', { name: 'revenue' });
    expect(one.data?.['metrics'][0]).toMatchObject({ definition: 'Sales of every campaign, returns excluded.', column: 'sales', aggregate: 'sum' });
  });

  it('proposes a draft, and never changes a certified one', async () => {
    const proposed = await call('propose_metric', { name: 'best_campaign', title: 'Best campaign', definition: 'Sales of the best campaign.', dataset: DATASET.name, column: 'sales', aggregate: 'max' });
    expect(proposed.data?.['metric']).toMatchObject({ name: 'best_campaign', status: 'draft', by_assistant: true });
    const refused = await call('propose_metric', { name: 'revenue', title: 'Revenue', definition: 'Other.', dataset: DATASET.name, column: 'sales', aggregate: 'avg' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/is certified: a team lead changes it/);
  });
});
