import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ComponentSpec } from '../../web/src/api';
import { blockContent, freeName, sourceName, textContent, widthFor } from '../../web/src/pages/dashboard/insert';
import { validateDashboard } from '../../src/dashboards/validate';
import type { ComponentSpec as ServerSpec } from '../../src/plugins';

/** Blocks added by hand from the studio's library: each component turned to the page's data, and accepted by the validator. */

const core = JSON.parse(readFileSync('plugins/core/plugin.json', 'utf8')) as { components: (ComponentSpec & { example: string })[] };
const COLUMNS = [
  { name: 'campaign', type: 'String' },
  { name: 'day', type: 'Date' },
  { name: 'channel', type: 'LowCardinality(String)' },
  { name: 'leads', type: 'UInt64' },
  { name: 'sales', type: 'Float64' },
  { name: 'spend', type: 'Decimal(12, 2)' },
];

const check = (html: string) =>
  validateDashboard(
    { title: 'By hand', data: { leads: { dataset: 'leads_by_day' } }, html },
    {
      datasets: new Map([['leads_by_day', { name: 'leads_by_day', columns: COLUMNS, parameters: [] }]]) as never,
      components: new Map(core.components.map((c) => [c.tag, c as unknown as ServerSpec])),
    },
  );

describe('a block added by hand', () => {
  it('fits each core component to the page’s data, as the validator accepts it', () => {
    const refused: string[] = [];
    for (const spec of core.components) {
      const content = blockContent(spec, 'leads', COLUMNS, spec.title);
      expect(content, spec.tag).not.toBeNull();
      const result = check(`<section data-block="${spec.title}" data-width="${widthFor(spec.tag)}">\n  ${content}\n</section>`);
      if (!result.ok) refused.push(`${spec.tag}: ${result.errors.join(' ')}`);
    }
    expect(refused).toEqual([]);
  });

  it('takes numbers for values, dates for days and texts for names', () => {
    const bar = core.components.find((c) => c.tag === 'pt-bar-chart')!;
    expect(blockContent(bar, 'leads', COLUMNS, 'Leads by campaign')).toBe('<pt-bar-chart data="leads" x="campaign" y="leads" format="num" title="Leads by campaign"></pt-bar-chart>');
    const line = core.components.find((c) => c.tag === 'pt-line-chart')!;
    expect(blockContent(line, 'leads', COLUMNS, 'Leads per day')).toContain('x="day" y="leads"');
    // What wraps it in the example stays around it.
    const spark = core.components.find((c) => c.tag === 'pt-sparkline')!;
    expect(blockContent(spark, 'leads', COLUMNS, 'Leads')).toMatch(/^<div class="kpis"><pt-sparkline [^>]*data="leads"[^>]*><\/pt-sparkline><\/div>$/);
  });

  it('names a block and a data source without taking one the page has', () => {
    expect(freeName('Sales', ['Sales', 'Sales 2'])).toBe('Sales 3');
    expect(freeName('  New   block ', [])).toBe('New block');
    expect(sourceName('leads_by_day', {})).toBe('leads_by_day');
    expect(sourceName('leads_by_day', { leads_by_day: { dataset: 'leads_by_day' } })).toBe('leads_by_day');
    expect(sourceName('leads_by_day', { leads_by_day: { dataset: 'other' } })).toBe('leads_by_day_2');
    expect(textContent('Notes <b>', 'Type here')).toBe('<h2 class="title">Notes &lt;b></h2>\n  <p>Type here</p>');
  });
});
