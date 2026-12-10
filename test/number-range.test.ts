import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { validateDashboard, type ValidationContext } from '../src/dashboards/validate.js';
import type { ParamDef } from '../src/params.js';
import { PluginRegistry } from '../src/plugins.js';
import { numberRange } from '../src/shared/parameter.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, type World } from './helpers.js';

/** Number range filters: a box for each end, either open, each end a number parameter of the datasets (null when open). */

const plugins = PluginRegistry.load(resolve('plugins'), () => undefined);
const params = [
  { name: 'min', type: 'float', default: null },
  { name: 'max', type: 'float', default: null },
  { name: 'fixed', type: 'float', default: 3 },
  { name: 'name', type: 'string', default: null },
] as ParamDef[];
const ctx: ValidationContext = {
  datasets: new Map([['orders', { columns: [{ name: 'amount', type: 'Float64' }], parameters: params }]]),
  components: plugins.components([]),
};

const amount = { name: 'amount', type: 'number_range', label: 'Amount', min: 0, max: 5000, unit: '€' };
const page = (bind: Record<string, string>, html = '<p>{{o.amount|sum|num}}</p>', filters: unknown[] = [amount]) => ({
  title: 'Orders',
  filters,
  data: { o: { dataset: 'orders', params: bind } },
  html: `<section data-block="A">${html}</section>`,
});
const errors = (doc: unknown) => validateDashboard(doc, ctx).errors.join(' ');

describe('declaring a number range', () => {
  it('binds each end to a number parameter that may be null, and shows them', () => {
    expect(errors(page({ min: '{{filters.amount.from}}', max: '{{filters.amount.to}}' }, '<p>{{filters.amount.from|num}} – {{filters.amount.to|num}}</p>'))).toBe('');
    expect(errors(page({ min: '{{filters.amount.from}}' }, '<p>{{sum(o.amount) - filters.amount.from|num}}</p>'))).toBe('');
  });

  it('refuses it whole, a text parameter, a parameter that cannot be null, and a previous period', () => {
    expect(errors(page({ min: '{{filters.amount}}' }))).toMatch(/is a number range; use \{\{filters.amount.from\}\}/);
    expect(errors(page({ name: '{{filters.amount.from}}' }))).toMatch(/Parameter "name" is string; a number range feeds int or float parameters/);
    expect(errors(page({ fixed: '{{filters.amount.to}}' }))).toMatch(/an end of the range left open is null, so give it default null/);
    expect(errors(page({ min: '{{filters.amount.previous_from}}' }))).toMatch(/a number range has only .from and .to/);
    expect(errors(page({}, '<p>{{filters.amount}}</p>'))).toMatch(/Use filters.amount.from or filters.amount.to/);
    expect(errors(page({}, '<p>{{filters.amount.preset}}</p>'))).toMatch(/Use filters.amount.from or filters.amount.to/);
    expect(errors(page({}, '<p></p>', [{ ...amount, min: 10, max: 1 }]))).toMatch(/min \(10\) must be below max \(1\)/);
  });
});

describe('its ends', () => {
  it('are numbers between min and max, null when open or not a number, and swapped when given the wrong way round', () => {
    expect(numberRange(amount, '10', '200')).toEqual({ from: 10, to: 200 });
    expect(numberRange(amount, '', '200')).toEqual({ from: null, to: 200 });
    expect(numberRange(amount, 'abc', undefined)).toEqual({ from: null, to: null });
    expect(numberRange(amount, '-5', '9999')).toEqual({ from: 0, to: 5000 });
    expect(numberRange(amount, '300', '20')).toEqual({ from: 20, to: 300 });
    expect(numberRange({}, ['1.5', '7'], 'Infinity')).toEqual({ from: 1.5, to: null });
  });
});

describe('on the server', () => {
  let world: World;
  let boards: Dashboards;
  beforeAll(async () => {
    world = await buildWorld();
    const ana = (await authenticate(world.db, world.tokens.anaSpain))!;
    await new Workspace(world.services, ana).saveDataset({
      name: 'orders',
      sql: 'SELECT campaign, count() AS sales FROM orders WHERE ({min:Nullable(Float64)} IS NULL OR amount >= {min:Nullable(Float64)}) AND ({max:Nullable(Float64)} IS NULL OR amount <= {max:Nullable(Float64)}) GROUP BY campaign',
      parameters: [
        { name: 'min', type: 'float', default: null },
        { name: 'max', type: 'float', default: null },
      ],
    });
    boards = new Dashboards(world.services, ana);
    await boards.save({
      name: 'orders',
      source: 'mcp',
      doc: {
        title: 'Orders',
        filters: [amount],
        data: { o: { dataset: 'orders', params: { min: '{{filters.amount.from}}', max: '{{filters.amount.to}}' } } },
        html: '<section data-block="A"><p>{{o.sales|sum|num}}</p></section>',
      },
    });
  });
  afterAll(async () => {
    await world?.db.close();
  });

  it('passes each end to the dataset, null when open', async () => {
    world.calls.length = 0;
    const set = await boards.data('orders', 'draft', { 'amount.from': '100', 'amount.to': '20000' });
    expect(set.filters['amount']).toEqual({ from: 100, to: 5000 });
    expect(world.calls.at(-1)?.options.params).toMatchObject({ min: 100, max: 5000 });
    const open = await boards.data('orders', 'draft', { 'amount.to': '50' });
    expect(open.filters['amount']).toEqual({ from: null, to: 50 });
    expect(world.calls.at(-1)?.options.params).toMatchObject({ min: null, max: 50 });
  });
});
