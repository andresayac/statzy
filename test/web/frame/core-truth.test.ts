import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../web/frame/runtime';
import '../../../plugins/core/index.js';
import { charts, fakeEcharts, lastChart } from './fake-echarts';
import { click, draw, listen, page, send, source, text } from './harness';

/*
 * Charts and tables that must not misstate their data: categories in the order
 * of time whatever the order of the rows, empty values never shown as "null"
 * nor ranked as zeros, outcomes of a flow that can be read, amounts in several
 * currencies never counted together, and parts of a whole that were left out
 * said to be left out.
 */

beforeEach(() => {
  listen();
  charts.length = 0;
  window.echarts = fakeEcharts;
});

afterEach(() => {
  send({ type: 'select-mode', on: false });
  vi.restoreAllMocks();
});

function show(html: string, data: Record<string, unknown>) {
  draw(`<section data-block="b">${html}</section>`, { data });
  return page()!.querySelector<HTMLElement>('.pt-component')!;
}

describe('categories in their order', () => {
  it('a line chart in long format draws its dates in order, whatever order the rows came in', () => {
    // One campaign's days, then the other's: the order a GROUP BY without ORDER BY may return.
    const daily = source({ day: 'Date', campaign: 'String', leads: 'Int32' }, [
      ['2026-01-01', 'Alpha', 1],
      ['2026-01-03', 'Alpha', 3],
      ['2026-01-05', 'Alpha', 5],
      ['2026-01-02', 'Beta', 2],
      ['2026-01-04', 'Beta', 4],
    ]);
    show('<pt-line-chart data="daily" x="day" y="leads" series="campaign"></pt-line-chart>', { daily });
    const o = lastChart().option;
    expect(o.xAxis.data).toEqual(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05']);
    const alpha = o.series.find((s: { name: string }) => s.name === 'Alpha').data;
    const beta = o.series.find((s: { name: string }) => s.name === 'Beta').data;
    expect(alpha).toEqual([1, null, 3, null, 5]);
    expect(beta).toEqual([null, 2, null, 4, null]);
    expect(lastChart().getDom().getAttribute('aria-label')).toContain('Jan 1');
    expect(lastChart().getDom().getAttribute('aria-label')).toContain('Jan 5');
  });

  it('a line chart puts numbers in order, and an empty x last as "–", never as "null"', () => {
    const t = source({ week: 'Int32', n: 'Int32' }, [[3, 30], [null, 7], [1, 10], [10, 100], [2, 20]]);
    show('<pt-line-chart data="t" x="week" y="n"></pt-line-chart>', { t });
    const o = lastChart().option;
    expect(o.xAxis.data).toEqual(['1', '2', '3', '10', '–']);
    expect(o.series[0].data).toEqual([10, 20, 30, 100, 7]);
  });

  it('a combo chart and an unsorted bar chart draw dates in order; a sorted bar chart keeps its sort', () => {
    const d = source({ day: 'Date', spend: 'Float64', cpa: 'Float64' }, [
      ['2026-02-03', 30, 3],
      ['2026-02-01', 10, 1],
      ['2026-02-02', 20, 2],
    ]);
    show('<pt-combo-chart data="d" x="day" bars="spend" lines="cpa"></pt-combo-chart>', { d });
    expect(lastChart().option.series[0].data).toEqual([10, 20, 30]);
    show('<pt-bar-chart data="d" x="day" y="spend"></pt-bar-chart>', { d });
    expect(lastChart().option.series[0].data.map((v: number | { value: number }) => (typeof v === 'number' ? v : v.value))).toEqual([10, 20, 30]);
    show('<pt-bar-chart data="d" x="day" y="spend" sort="desc"></pt-bar-chart>', { d });
    expect(lastChart().option.series[0].data.map((v: number | { value: number }) => (typeof v === 'number' ? v : v.value))).toEqual([30, 20, 10]);
  });

  it('a bar chart of text categories keeps the order of the rows', () => {
    const t = source({ k: 'String', v: 'Int32' }, [['Zeta', 1], ['Alpha', 2], ['Mid', 3]]);
    show('<pt-bar-chart data="t" x="k" y="v"></pt-bar-chart>', { t });
    expect(lastChart().option.series[0].data.map((v: number | { value: number }) => (typeof v === 'number' ? v : v.value))).toEqual([1, 2, 3]);
  });
});

describe('pt-sankey', () => {
  it('writes the outcomes’ names inside the chart, left of their node, and cuts long names', () => {
    const flows = source({ from: 'String', to: 'String', n: 'Int32' }, [
      ['Search', 'Contacted', 60],
      ['Social', 'Contacted', 40],
      ['Contacted', 'Won deals over the quarter', 30],
      ['Contacted', 'Lost', 70],
    ]);
    show('<pt-sankey data="flows" from="from" to="to" value="n"></pt-sankey>', { flows });
    const s = lastChart().option.series[0];
    const label = (name: string) => s.data.find((d: { name: string }) => d.name === name).label;
    expect(label('Won deals over the quarter')).toEqual({ position: 'left' });
    expect(label('Lost')).toEqual({ position: 'left' });
    expect(label('Search')).toBeUndefined();
    expect(label('Contacted')).toBeUndefined();
    expect(s.right).toBe(4);
    expect(s.label.overflow).toBe('truncate');
    expect(s.label.width).toBeGreaterThanOrEqual(72);
  });
});

describe('pt-histogram', () => {
  it('never counts amounts in several currencies on one scale', () => {
    const orders = source({ amount: 'Float64', cur: 'String' }, [[10, 'EUR'], [20, 'USD'], [30, 'EUR']]);
    const el = show('<pt-histogram data="orders" value="amount" format="money:cur"></pt-histogram>', { orders });
    expect(text(el.querySelector('.pt-notice'))).toMatch(/several currencies/);
    expect(charts).toHaveLength(0);
  });

  it('keeps the currency of a single one, and asks for at most 60 ranges', () => {
    const orders = source({ amount: 'Float64', cur: 'String' }, Array.from({ length: 200 }, (_, i) => [i, 'EUR']));
    show('<pt-histogram data="orders" value="amount" format="money:cur" bins="500"></pt-histogram>', { orders });
    const o = lastChart().option;
    expect(o.xAxis.data[0]).toMatch(/€/);
    expect(o.series[0].data.length).toBeLessThanOrEqual(61);
  });
});

describe('pt-treemap', () => {
  it('says how many groups with a total of zero or less it leaves out', () => {
    const t = source({ g: 'String', v: 'Int32' }, [['A', 100], ['B', -300], ['C', 0], ['D', 50], ['E', 30], ['E', -40]]);
    const el = show('<pt-treemap data="t" group="g" value="v"></pt-treemap>', { t });
    expect(lastChart().option.series[0].data.map((d: { name: string }) => d.name)).toEqual(['A', 'D']);
    expect(text(el.querySelector('.pt-chart-note'))).toBe('Groups with a total of zero or less, not shown: 3.');
  });

  it('keeps the amount of parents past its limit in "Other"', () => {
    const t = source({ p: 'String', g: 'String', v: 'Int32' }, [['P1', 'a', 50], ['P2', 'b', 30], ['P3', 'c', 15], ['P4', 'd', 5]]);
    show('<pt-treemap data="t" parent="p" group="g" value="v" limit="3"></pt-treemap>', { t });
    const nodes = lastChart().option.series[0].data;
    expect(nodes.map((n: { name: string; value: number }) => [n.name, n.value])).toEqual([
      ['P1', 50],
      ['P2', 30],
      ['Other', 20],
    ]);
  });

  it('shows the empty state, with the note, when no group has a positive total', () => {
    const t = source({ g: 'String', v: 'Int32' }, [['A', -1], ['B', 0]]);
    const el = show('<pt-treemap data="t" group="g" value="v"></pt-treemap>', { t });
    expect(el.querySelector('.pt-empty')).not.toBeNull();
    expect(text(el.querySelector('.pt-chart-note'))).toBe('Groups with a total of zero or less, not shown: 2.');
  });
});

describe('pt-table sorting', () => {
  const t = source({ k: 'String', rate: 'Float64', note: 'String' }, [
    ['a', 0.2, 'x'],
    ['b', null, null],
    ['c', -0.1, 'b'],
    ['d', 0, ''],
    ['e', null, 'a'],
    ['f', 0.5, 'c'],
  ]);
  const firstColumn = (el: Element) => Array.from(el.querySelectorAll('tbody tr')).map((tr) => text(tr.children[0]));
  const header = (el: Element, name: string) => Array.from(el.querySelectorAll('thead button')).find((b) => text(b).startsWith(name))!;

  it('puts empty cells last, both ways, and never among the zeros', () => {
    const el = show('<pt-table data="t" columns="k,rate,note"></pt-table>', { t });
    click(header(el, 'rate'));
    expect(firstColumn(el)).toEqual(['f', 'a', 'd', 'c', 'b', 'e']);
    click(header(el, 'rate'));
    expect(firstColumn(el)).toEqual(['c', 'd', 'a', 'f', 'b', 'e']);
    click(header(el, 'note'));
    expect(firstColumn(el)).toEqual(['e', 'c', 'f', 'a', 'b', 'd']);
  });
});

describe('signals that are never colour alone', () => {
  it('a heat map of values crossing zero shades losses in the signal colour, even around zero', () => {
    const sheet = document.createElement('style');
    sheet.textContent = ':root { --accent: #047857; --accent-soft: #e6f4ed; --surface: #ffffff; --bad: #b93d0a; }';
    document.head.appendChild(sheet);
    try {
      const profit = source({ m: 'String', r: 'String', p: 'Int32' }, [['Jan', 'A', -50], ['Feb', 'A', 20], ['Mar', 'A', 80], ['Apr', 'A', -10]]);
      show('<pt-heatmap data="p" x="m" y="r" value="p"></pt-heatmap>', { p: profit });
      const o = lastChart().option;
      expect([o.visualMap.min, o.visualMap.max]).toEqual([-80, 80]);
      expect(o.visualMap.inRange.color).toEqual(['#b93d0a', '#ffffff', '#047857']);
    } finally {
      sheet.remove();
    }
  });

  it('a component that fails keeps its title, and says so as a status', () => {
    const t = source({ k: 'String', v: 'Int32' }, [['a', 1]]);
    const el = show('<pt-bar-chart data="t" x="k" y="nope" title="Sales by store"></pt-bar-chart>', { t });
    expect(text(el.querySelector('.pt-component-title'))).toBe('Sales by store');
    expect(el.querySelector('.pt-error')!.getAttribute('role')).toBe('status');
  });

  it('a key figure in a warning tone, and a highlighted row, say it in words to screen readers', () => {
    const totals = source({ v: 'Int32' }, [[3]]);
    const kpi = show('<pt-kpi label="Open tickets" data="t" value="v" tone="bad"></pt-kpi>', { t: totals });
    expect(kpi.querySelector('.kpi-label .pt-sr-only')!.textContent).toBe(', Off target');
    const rows = source({ k: 'String', n: 'Int32' }, [['a', 0], ['b', 2]]);
    const table = show('<pt-table data="r" highlight="n == 0"></pt-table>', { r: rows });
    const marked = table.querySelector('tr.pt-highlight td')!;
    expect(marked.querySelector('.pt-sr-only')!.textContent).toBe('Highlighted: ');
    expect(table.querySelectorAll('tr.pt-highlight')).toHaveLength(1);
  });
});
