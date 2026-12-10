import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { validateDashboard, type ValidationContext } from '../src/dashboards/validate.js';
import type { ParamDef } from '../src/params.js';
import { PluginRegistry } from '../src/plugins.js';
import { parameterValue, stepDecimals } from '../src/shared/parameter.js';
import { contextMessage } from '../src/ai/prompt.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, type World } from './helpers.js';

/**
 * What-if parameters: a number the viewer sets (a growth rate, a price) that
 * the page's calculations read as {{filters.NAME}}, and that never reaches a
 * query.
 */

const plugins = PluginRegistry.load(resolve('plugins'), () => undefined);
const ctx: ValidationContext = {
  datasets: new Map([
    [
      'sales',
      {
        columns: [
          { name: 'campaign', type: 'String' },
          { name: 'revenue', type: 'Float64' },
        ],
        parameters: [{ name: 'q', type: 'string', default: '' }] as ParamDef[],
      },
    ],
  ]),
  components: plugins.components([]),
};

const growth = { name: 'growth', type: 'parameter', label: 'Growth', default: 5, min: 0, max: 30, step: 1, unit: '%' };
const page = (html: string, more: Record<string, unknown> = {}) => ({
  title: 'What if',
  filters: [growth],
  data: { s: { dataset: 'sales' } },
  html: `<section data-block="A">${html}</section>`,
  ...more,
});
const errors = (doc: unknown) => validateDashboard(doc, ctx).errors.join(' ');

describe('declaring a parameter', () => {
  it('is read whole in text and in calculations', () => {
    expect(errors(page('<p>{{filters.growth}} %</p><p>{{sum(s.revenue) * (1 + filters.growth / 100)|money0}}</p>'))).toBe('');
    expect(errors(page('<p data-each="r in s">{{r.revenue * filters.growth / 100|num}}</p>'))).toBe('');
  });

  it('refuses a field of it, an aggregate of it, or a calculation that reads an undeclared one', () => {
    expect(errors(page('<p>{{filters.growth.from}}</p>'))).toMatch(/"filters.growth" is a parameter, a number: write \{\{filters.growth\}\}/);
    expect(errors(page('<p>{{sum(s.revenue) * filters.margin}}</p>'))).toMatch(/"filters.margin" is not a declared filter/);
    // A date range in a calculation is still refused: it is a date.
    const dated = page('<p>{{s.revenue * filters.period.from}}</p>', { filters: [growth, { name: 'period', type: 'date_range' }] });
    expect(errors(dated)).toMatch(/filters.period is a date/);
  });

  it('never feeds a query', () => {
    const bound = page('<p>{{s.revenue}}</p>', { data: { s: { dataset: 'sales', params: { q: '{{filters.growth}}' } } } });
    expect(errors(bound)).toMatch(/"growth" is a what-if parameter; it never reaches the data/);
  });

  it('keeps its default between min and max', () => {
    expect(errors(page('<p>{{filters.growth}}</p>', { filters: [{ ...growth, min: 10, max: 5 }] }))).toMatch(/min \(10\) must be below max \(5\)/);
    expect(errors(page('<p>{{filters.growth}}</p>', { filters: [{ ...growth, default: 40 }] }))).toMatch(/The default \(40\) must be between min and max/);
    expect(errors(page('<p>{{filters.growth}}</p>', { filters: [{ name: 'growth', type: 'parameter', default: 2.5 }] }))).toBe('');
    expect(errors(page('<p>{{filters.growth}}</p>', { filters: [{ ...growth, step: 0 }] }))).toMatch(/step/);
  });
});

describe('its value', () => {
  it('is the number the address gives, kept between min and max, or the default', () => {
    expect(parameterValue(growth, '12')).toBe(12);
    expect(parameterValue(growth, ['7', '9'])).toBe(7);
    expect(parameterValue(growth, '99')).toBe(30);
    expect(parameterValue(growth, '-4')).toBe(0);
    for (const raw of [undefined, '', 'abc', '1e400', 'Infinity', ' ', '1'.repeat(40)]) expect(parameterValue(growth, raw), String(raw)).toBe(5);
    expect(parameterValue({ default: 1 }, '-1000000')).toBe(-1000000);
  });

  it('is written with the decimals of its step', () => {
    expect(stepDecimals(undefined)).toBe(0);
    expect(stepDecimals(1)).toBe(0);
    expect(stepDecimals(0.25)).toBe(2);
    expect(stepDecimals(1e-7)).toBe(7);
  });
});

describe('on the server', () => {
  let world: World;
  let boards: Dashboards;
  beforeAll(async () => {
    world = await buildWorld();
    const ana = (await authenticate(world.db, world.tokens.anaSpain))!;
    await new Workspace(world.services, ana).saveDataset(DATASET);
    boards = new Dashboards(world.services, ana);
    await boards.save({
      name: 'plan',
      source: 'mcp',
      doc: {
        title: 'Plan',
        filters: [growth],
        data: { sales: { dataset: DATASET.name } },
        html: '<section data-block="A"><p>{{sum(sales.sales) * (1 + filters.growth / 100)|num}}</p></section>',
      },
    });
  });
  afterAll(async () => {
    await world?.db.close();
  });

  it('resolves it with the data, without passing it to the query', async () => {
    world.calls.length = 0;
    const set = await boards.data('plan', 'draft', { growth: '12' });
    expect(set.filters['growth']).toBe(12);
    expect(world.calls.every((c) => !Object.values(c.options.params ?? {}).includes(12))).toBe(true);
    expect((await boards.data('plan', 'draft', {})).filters['growth']).toBe(5);
    expect((await boards.data('plan', 'draft', { growth: 'x' })).filters['growth']).toBe(5);
    expect((await boards.data('plan', 'draft', { growth: '500' })).filters['growth']).toBe(30);
  });

  it('tells the assistant the value on screen as a filter the server read', () => {
    const text = contextMessage({ dashboard: { name: 'plan', title: 'Plan', version: 'draft', number: 1, draft: 1, published: null }, filters: { growth: '12' } });
    expect(text).toContain('"growth":"12"');
  });
});
