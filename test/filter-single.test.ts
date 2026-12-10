import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { ParamDef } from '../src/params.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, type World } from './helpers.js';

/** A list filter of one choice at a time (multiple: false): one default at most, and one value bound. */

let world: World;
let boards: Dashboards;

const doc = (defaults?: string[]) => ({
  title: 'By campaign',
  filters: [{ name: 'campaign', type: 'list' as const, label: 'Campaign', multiple: false, options: { data: 'choices', column: 'campaign' }, ...(defaults ? { default: defaults } : {}) }],
  data: {
    choices: { dataset: 'campaigns' },
    sales: { dataset: 'sales', params: { campaigns: '{{filters.campaign}}' } },
  },
  html: '<section data-block="A"><pt-kpi label="Sales" data="sales" value="sales" aggregate="sum"></pt-kpi></section>',
});

beforeAll(async () => {
  world = await buildWorld();
  const who = (await authenticate(world.db, world.tokens.anaSpain))!;
  const ws = new Workspace(world.services, who);
  await ws.saveDataset({ name: 'campaigns', sql: 'SELECT campaign, count() AS sales FROM orders GROUP BY campaign', parameters: [] });
  await ws.saveDataset({
    name: 'sales',
    sql: 'SELECT campaign, count() AS sales FROM orders WHERE (empty({campaigns:Array(String)}) OR campaign IN {campaigns:Array(String)}) GROUP BY campaign',
    parameters: [{ name: 'campaigns', type: 'string[]', default: [] }] as ParamDef[],
  });
  boards = new Dashboards(world.services, who);
});

afterAll(async () => {
  await world?.db.close();
});

describe('a list of one choice', () => {
  it('opens on one default choice at most', async () => {
    await expect(boards.save({ name: 'two', doc: doc(['campaign_1', 'campaign_2']), source: 'mcp' })).rejects.toThrow(/one default choice at most/);
    expect((await boards.save({ name: 'one', doc: doc(['campaign_1']), source: 'mcp' })).status).toBe('created');
  });

  it('binds only the first choice asked for', async () => {
    world.calls.length = 0;
    await boards.data('one', 'draft', { campaign: ['campaign_2', 'campaign_3'] });
    const call = world.calls.find((c) => c.sql.includes('IN'));
    expect(call?.options.params).toMatchObject({ campaigns: ['campaign_2'] });
  });
});
