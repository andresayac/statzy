import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authenticate, type Principal } from '../src/auth.js';
import { Conversations } from '../src/ai/conversations.js';
import { visualProblems, type Visual } from '../src/ai/analysis.js';
import { pinVisual, PinSchema } from '../src/ai/pin.js';
import { Dashboards } from '../src/dashboards/service.js';
import { importTable } from '../src/imports.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, sampleDashboard, type World } from './helpers.js';

/**
 * Pinning a chart of an analysis to a dashboard: the dataset is saved on the
 * connection its query reads (and quoted that way), keeps only the query's
 * own parameters, says the values it keeps, never takes over a dataset of the
 * same name, and is checked as a chart of the chat is.
 *
 * Team demo/spain: Ana (lead). Its replica answers with sales per campaign.
 */

let world: World;
let ana: Principal;
let chats: Conversations;
let conv = '';
const sales = { columns: [{ name: 'campaign', type: 'String' }, { name: 'sales', type: 'UInt64' }], rows: [['campaign_6', 60]], truncated: false };

const pin = (visual: Record<string, unknown>) => pinVisual(world.services, ana, chats, conv, PinSchema.parse({ dashboard: 'sales', visual }));
const draft = () => new Dashboards(world.services, ana).get('sales', 'draft');
const dataset = async (name: string) =>
  (await world.db.query<{ sql: string; parameters: unknown; connection: string }>(
    'SELECT d.sql, d.parameters, c.name AS connection FROM datasets d JOIN connections c ON c.id = d.connection_id WHERE d.team_id = $1 AND d.name = $2',
    [ana.teamId, name],
  ))[0];

beforeAll(async () => {
  world = await buildWorld();
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, ana).saveDataset(DATASET);
  await new Dashboards(world.services, ana).save({ name: 'sales', doc: sampleDashboard(), source: 'mcp' });
  chats = new Conversations(world.db, ana);
  conv = (await chats.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' })).id;
  await chats.append(conv, 1, [{ role: 'user', content: [{ type: 'text', text: 'Which campaign sells the most?' }] }]);
});

afterAll(async () => {
  await world?.files.closeAll();
  await world?.db.close();
});

describe('a pinned chart', () => {
  it('keeps the values the analysis used, and says them in its title; a placeholder written in a text is not a parameter', async () => {
    const sql = "SELECT campaign, count() AS sales FROM orders WHERE campaign = {campaign:String} AND campaign <> '{note: String}' GROUP BY campaign";
    const e = await chats.addEvidence(conv, 1, 'run_query', { sql, connection: 'replica', params: { campaign: 'campaign_6' } }, sales);
    const r = await pin({ evidence: e, kind: 'bar', title: 'Sales of one campaign', x: 'campaign', y: ['sales'] });
    expect(r.dataset).toBe('pin_sales_of_one_campaign');
    expect((await dataset(r.dataset))!.parameters).toEqual([{ name: 'campaign', type: 'string', default: 'campaign_6' }]);
    expect((await draft()).doc.html).toContain('title="Sales of one campaign (campaign campaign_6)"');
  });

  it('never takes over a dataset of the same name saved meanwhile', async () => {
    const e = await chats.addEvidence(conv, 1, 'run_query', { sql: 'SELECT campaign, count() AS sales FROM orders GROUP BY campaign', connection: 'replica' }, sales);
    const first = await pin({ evidence: e, kind: 'table', title: 'Top campaigns', columns: ['campaign'] });
    expect(first.dataset).toBe('pin_top_campaigns');
    const before = (await dataset('pin_top_campaigns'))!.sql;
    // The name looked free when it was chosen: another pin saved it a moment later.
    const listed = vi.spyOn(Workspace.prototype, 'listDatasets').mockResolvedValueOnce({ datasets: [] } as never);
    try {
      const second = await pin({ evidence: e, kind: 'table', title: 'Top campaigns', columns: ['campaign', 'sales'] });
      expect(second.dataset).toBe('pin_top_campaigns_2');
    } finally {
      listed.mockRestore();
    }
    expect((await dataset('pin_top_campaigns'))!.sql).toBe(before);
  });

  it('is checked as a chart of the chat: its conditions, and no order over a result that was cut', async () => {
    const cut = await chats.addEvidence(conv, 1, 'run_query', { sql: 'SELECT campaign, count() AS sales FROM orders GROUP BY campaign', connection: 'replica' }, { ...sales, truncated: true });
    await expect(pin({ evidence: cut, kind: 'bar', title: 'Best', x: 'campaign', y: ['sales'], sort_by: 'sales', limit: 5 })).rejects.toMatchObject({ code: 'pin.visual' });
    await expect(pin({ evidence: cut, kind: 'bar', title: 'Best', x: 'campaign', y: ['sales'], where: ['sales is big'] })).rejects.toMatchObject({ code: 'pin.visual' });
    const cutAgain: Visual = { evidence: 'E1', kind: 'bar', title: 'x', x: 'campaign', y: ['sales'], columns: [], where: [], sort_by: 'sales', order: 'desc', limit: 10 };
    const columns = new Map([['E1', ['campaign', 'sales']]]);
    expect(visualProblems(cutAgain, columns, 'The chart')).toEqual([]);
    expect(visualProblems(cutAgain, columns, 'The chart', new Set(['E1']))).toEqual([expect.stringContaining('kept only its first')]);
  });

  it('is saved on the connection its query reads, and quoted its way', async () => {
    const imported = await importTable(world.db, world.files, world.services.pool, ana, {
      table: 'targets',
      fileName: 'targets.csv',
      header: ['customer', 'target'],
      rows: [
        ['Northwind', '1500'],
        ['Contoso', '200'],
      ],
      commaDecimals: false,
      replace: false,
    });
    await new Workspace(world.services, ana).saveDataset({ name: 'targets_by_customer', connection: imported.connection, sql: 'SELECT customer, target FROM targets' });
    const e = await chats.addEvidence(
      conv,
      1,
      'run_query',
      { sql: 'SELECT customer, target FROM {{dataset:targets_by_customer}}' },
      { columns: [{ name: 'customer', type: 'VARCHAR' }, { name: 'target', type: 'BIGINT' }], rows: [['Northwind', 1500]], truncated: false },
    );
    const r = await pin({ evidence: e, kind: 'table', title: 'Big targets', columns: ['customer', 'target'], where: ['target > 1000'] });
    const saved = (await dataset(r.dataset))!;
    expect(saved.connection).toBe(imported.connection);
    expect(saved.sql).toContain('"target" > 1000');
  });
});
