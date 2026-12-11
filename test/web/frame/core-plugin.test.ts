import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../web/frame/runtime';
import '../../../plugins/core/index.js';
import { charts, fakeEcharts, lastChart } from './fake-echarts';
import { click, draw, key, listen, page, send, sent, source, text } from './harness';

/*
 * The core plugin (pt-kpi, pt-bar-chart, pt-line-chart, pt-table, pt-tree),
 * drawn by the frame's runtime as a dashboard would be. Charts go to a
 * stand-in for ECharts, so the tests read the option each chart would draw.
 */

beforeEach(() => {
  listen();
  charts.length = 0;
  window.echarts = fakeEcharts;
});

afterEach(() => {
  send({ type: 'select-mode', on: false });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Draws one component in a block, with its data sources. */
function show(html: string, data: Record<string, unknown>, more: Record<string, unknown> = {}) {
  draw(`<section data-block="b">${html}</section>`, { data, ...more });
  return page()!.querySelector<HTMLElement>('.pt-component')!;
}

/** What the frame puts before the message of a component that threw: the plugin's own words follow. */
const FAILED = 'This component failed to draw: ';

/** The plugin's message in a component's error box, after what the frame says first. */
function failure(el: Element) {
  const shown = text(el.querySelector('.pt-error'));
  expect(shown.startsWith(FAILED)).toBe(true);
  return shown.slice(FAILED.length);
}

const cells = (el: Element, selector = 'tbody tr') => Array.from(el.querySelectorAll(selector)).map((tr) => Array.from(tr.children).map(text));
const dateText = (options: Intl.DateTimeFormatOptions, ...utc: [number, number, number, number?, number?]) =>
  new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(Date.UTC(...(utc as [number, number, number, number, number])));

describe('pt-kpi', () => {
  const totals = source({ sales: 'Int32', sales_prev: 'Int32', cpl: 'Float64', cpl_prev: 'Float64', currency: 'String' }, [[1120, 1000, 9.5, 10, 'EUR']]);

  it('shows one figure with its label, tone and note', () => {
    const el = show('<pt-kpi label="Sales" data="totals" value="sales" format="num" tone="good" note="Confirmed orders"></pt-kpi>', { totals });
    expect(text(el.querySelector('.kpi-label'))).toBe('Sales');
    expect(el.querySelector('.kpi-value')!.className).toBe('kpi-value good');
    expect(text(el.querySelector('.kpi-value'))).toBe('1,120');
    expect(text(el.querySelector('.kpi-note'))).toBe('Confirmed orders');
    expect(el.querySelector('.kpi-compare')).toBeNull();

    // An unknown tone is no tone; a figure without data is empty.
    const bare = show('<pt-kpi label="Sales" value="sales" tone="loud"></pt-kpi>', {});
    expect(bare.querySelector('.kpi-value')!.className).toBe('kpi-value');
    expect(text(bare.querySelector('.kpi-value'))).toBe('–');
  });

  it('shows the change against the previous period in arrows, colors, signs and words', () => {
    const change = (attrs: string, row: (string | number)[] = [1120, 1000, 9.5, 10, 'EUR']) => {
      const el = show(`<pt-kpi label="Sales" data="totals" value="sales" format="num" ${attrs}></pt-kpi>`, {
        totals: source({ sales: 'Int32', sales_prev: 'Int32', cpl: 'Float64', cpl_prev: 'Float64', currency: 'String' }, [row]),
      });
      const d = el.querySelector<HTMLElement>('.pt-delta');
      const was = el.querySelector('.pt-delta-was');
      return d && { tone: d.className.replace('pt-delta ', ''), shown: d.textContent, said: d.getAttribute('aria-label'), title: d.title, was: was?.textContent };
    };
    expect(change('compare="sales_prev" better="up"')).toEqual({
      tone: 'good',
      shown: '▲ 12.0% ✓',
      said: 'Up 12.0% vs previous period (1,000), better',
      title: 'vs previous period: 1,000',
      // For touch screens, under the change: the value, without saying again what it is compared with.
      was: 'Before: 1,000',
    });
    expect(change('compare="sales_prev" better="down"')).toMatchObject({ tone: 'bad', said: 'Up 12.0% vs previous period (1,000), worse' });
    expect(change('compare="sales_prev" better="down"')!.shown).toMatch(/^▲ 12\.0% ⚠/);
    // A change under 5 %, or one that is neither good nor bad, stays grey and says nothing more.
    expect(change('compare="sales_prev" better="up"', [1030, 1000, 0, 0, 'EUR'])).toMatchObject({ tone: 'flat', shown: '▲ 3.0%', said: 'Up 3.0% vs previous period (1,000)' });
    expect(change('compare="sales_prev"', [800, 1000, 0, 0, 'EUR'])).toMatchObject({ tone: 'flat', shown: '▼ 20.0%', said: 'Down 20.0% vs previous period (1,000)' });
    expect(change('compare="sales_prev" better="up"', [1000, 1000, 0, 0, 'EUR'])).toMatchObject({ tone: 'flat', shown: '0.0%', said: 'No change vs previous period (1,000)' });
    // Nothing to compare with: no change shown.
    expect(change('compare="sales_prev"', [1000, 0, 0, 0, 'EUR'])).toBeNull();
    expect(change('compare="nope"')).toBeNull();
    // The change of another measure than the one shown, in its own format.
    expect(change('compare="cpl_prev" compare-value="cpl" compare-format="money:EUR" better="down"')).toMatchObject({
      tone: 'good',
      said: 'Down 5.0% vs previous period (€10.00), better',
      title: 'vs previous period: €10.00',
      was: 'Before: €10.00',
    });
  });

  it('never adds up amounts in several currencies, nor compares them', () => {
    const mixed = source({ amount: 'Float64', amount_prev: 'Float64', currency: 'String' }, [
      [10, 5, 'EUR'],
      [20, 5, 'USD'],
    ]);
    const el = show('<pt-kpi label="Spend" data="mixed" value="amount" aggregate="sum" format="money:currency" compare="amount_prev"></pt-kpi>', { mixed });
    expect(text(el.querySelector('.kpi-value'))).toBe('Mixed currencies');
    expect(el.querySelector('.pt-delta')).toBeNull();
    // The first row alone is in one currency.
    const first = show('<pt-kpi label="Spend" data="mixed" value="amount" format="money:currency"></pt-kpi>', { mixed });
    expect(text(first.querySelector('.kpi-value'))).toBe('€10.00');
    const lastRow = show('<pt-kpi label="Spend" data="mixed" value="amount" aggregate="last" format="money:currency"></pt-kpi>', { mixed });
    expect(text(lastRow.querySelector('.kpi-value'))).toBe('$20.00');
  });

  it('opens its detail list from the figure, with the inputs it sets', () => {
    const el = show('<pt-kpi label="Sales" data="totals" value="sales" drill="orders" drill-set="figure:contacted, campaign"></pt-kpi>', { totals });
    const figure = el.querySelector<HTMLElement>('.kpi-value')!;
    expect(figure.getAttribute('role')).toBe('button');
    click(figure);
    key(figure, { key: ' ' });
    expect(sent('drill')).toEqual([
      { type: 'drill', name: 'orders', inputs: { figure: 'contacted', campaign: 'campaign' }, title: 'Sales' },
      { type: 'drill', name: 'orders', inputs: { figure: 'contacted', campaign: 'campaign' }, title: 'Sales' },
    ]);
  });

  it('says a total over a cut-off data source is partial, but not a single value', () => {
    const cut = source({ sales: 'Int32' }, [[1], [2]], true);
    const sum = show('<pt-kpi label="Sales" data="cut" value="sales" aggregate="sum"></pt-kpi>', { cut });
    expect(text(sum.querySelector('.kpi-value'))).toBe('3');
    expect(text(sum.querySelector('.pt-truncated'))).toBe('Computed from the first 2 rows only; the data source returned more.');
    const first = show('<pt-kpi label="Sales" data="cut" value="sales"></pt-kpi>', { cut });
    expect(first.querySelector('.pt-truncated')).toBeNull();
  });
});

describe('pt-bar-chart', () => {
  const byCampaign = source({ campaign: 'String', sales: 'Int32', cost: 'Float64' }, [
    ['A', 10, 1.5],
    ['B', 30, 2],
    [null, 20, 3],
    ['__proto__', 5, 1],
  ]);

  it('sets the filters of the page from the row of the bar clicked', () => {
    show('<pt-bar-chart data="by" x="campaign" y="sales" sort="desc" click-filters="person:campaign" click-tab="person"></pt-bar-chart>', { by: byCampaign });
    lastChart().fire('click', { dataIndex: 0 });
    expect(sent('filter')).toEqual([{ type: 'filter', values: { person: 'B' }, tab: 'person' }]);
    // Without click attributes a click does nothing.
    show('<pt-bar-chart data="by" x="campaign" y="sales"></pt-bar-chart>', { by: byCampaign });
    lastChart().fire('click', { dataIndex: 0 });
    expect(sent('filter')).toHaveLength(1);
  });

  it('draws one bar per row, sorted, described in words for screen readers', () => {
    const el = show('<pt-bar-chart data="by" x="campaign" y="sales" title="Sales" sort="desc" format="num"></pt-bar-chart>', { by: byCampaign });
    const { option, dom } = lastChart();
    // A category named like an object's own property gets an invisible joiner, so ECharts' caches stay sound.
    expect(option.xAxis.data).toEqual(['B', '–', 'A', '__proto__⁠']);
    expect(option.xAxis.type).toBe('category');
    expect(option.series).toHaveLength(1);
    expect(option.series[0]).toMatchObject({ name: 'sales', type: 'bar', data: [30, 20, 10, 5], label: { show: false } });
    // One series is drawn in the page's accent (here the first of the palette: jsdom has no style sheet).
    expect(option.color).toEqual(['#257de0']);
    expect(option.legend).toBeUndefined();
    expect(option.tooltip.valueFormatter(1234.5)).toBe('1,234.5');
    expect(option.yAxis.axisLabel.formatter(1500)).toBe('1.5K');
    expect(text(el.querySelector('.pt-component-title'))).toBe('Sales');
    expect(dom.style.height).toBe('280px');
    expect(dom.getAttribute('role')).toBe('img');
    expect(dom.getAttribute('aria-label')).toBe('Bar chart: Sales. 4 categories, from B to __proto__. sales: first 30, last 5, lowest 5 (__proto__), highest 30 (B).');

    show('<pt-bar-chart data="by" x="campaign" y="sales" sort="asc" height="400"></pt-bar-chart>', { by: byCampaign });
    expect(lastChart().option.series[0].data).toEqual([5, 10, 20, 30]);
    expect(lastChart().dom.style.height).toBe('400px');
  });

  it('groups or stacks several series, across or up, with a legend', () => {
    show('<pt-bar-chart data="by" x="campaign" y="sales,cost" labels="Sales,Cost" orientation="horizontal" stacked="true"></pt-bar-chart>', { by: byCampaign });
    const { option } = lastChart();
    expect(option.xAxis.type).toBe('value');
    expect(option.yAxis).toMatchObject({ type: 'category', inverse: true });
    expect(option.series.map((s: { name: string; stack: string }) => [s.name, s.stack])).toEqual([
      ['Sales', 'total'],
      ['Cost', 'total'],
    ]);
    // Only the outer end of a stack is rounded.
    expect(option.series[0].itemStyle.borderRadius).toBe(0);
    expect(option.series[1].itemStyle.borderRadius).toEqual([0, 2, 2, 0]);
    expect(option.legend).toBeDefined();
    expect(option.grid.top).toBe(36);
    expect(option.color).toHaveLength(8);

    // A short ranking across shows its values at the end of each bar.
    show('<pt-bar-chart data="by" x="campaign" y="sales" orientation="horizontal" format="int"></pt-bar-chart>', { by: byCampaign });
    expect(lastChart().option.series[0].label.show).toBe(true);
    expect(lastChart().option.series[0].label.formatter({ value: 1234.4 })).toBe('1,234');
    // Room for the longest amount at the bars' ends.
    expect(lastChart().option.grid.right).toBeGreaterThanOrEqual(40);
  });

  it('draws at most 50 categories unless the page sets a limit, and says so', () => {
    const many = source({ k: 'String', v: 'Int32' }, Array.from({ length: 60 }, (_, i) => [`k${i}`, i]));
    const el = show('<pt-bar-chart data="many" x="k" y="v"></pt-bar-chart>', { many });
    expect(lastChart().option.xAxis.data).toHaveLength(50);
    expect(text(el.querySelector('.pt-chart-note'))).toBe('Showing the first 50 of 60 categories.');
    const limited = show('<pt-bar-chart data="many" x="k" y="v" sort="desc" limit="3"></pt-bar-chart>', { many });
    expect(lastChart().option.xAxis.data).toEqual(['k59', 'k58', 'k57']);
    expect(limited.querySelector('.pt-chart-note')).toBeNull();
  });

  it('labels dates by what they cover: days, months, years and times', () => {
    const labels = (type: string, values: string[]) => {
      show('<pt-bar-chart data="d" x="at" y="n"></pt-bar-chart>', { d: source({ at: type, n: 'Int32' }, values.map((v, i) => [v, i])) });
      return lastChart().option.xAxis.data;
    };
    expect(labels('Date', ['2026-11-05', '2026-11-06'])).toEqual([dateText({ day: 'numeric', month: 'short' }, 2026, 10, 5), dateText({ day: 'numeric', month: 'short' }, 2026, 10, 6)]);
    expect(labels('Date', ['2026-10-01', '2026-11-01'])).toEqual([dateText({ month: 'short', year: 'numeric' }, 2026, 9, 1), dateText({ month: 'short', year: 'numeric' }, 2026, 10, 1)]);
    expect(labels('Date', ['2025-11-05', '2026-11-06'])[0]).toBe(dateText({ day: 'numeric', month: 'short', year: '2-digit' }, 2025, 10, 5));
    expect(labels('DateTime', ['2026-11-05 10:30:00', '2026-11-05 14:00:00'])[0]).toBe(
      dateText({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, 2026, 10, 5, 10, 30),
    );
    // Midnight date-times read as days; text that looks like a date stays text.
    expect(labels('DateTime', ['2026-11-05 00:00:00', '2026-11-06 00:00:00'])[1]).toBe(dateText({ day: 'numeric', month: 'short' }, 2026, 10, 6));
    expect(labels('String', ['2026-11-05', '2026-11-06'])).toEqual(['2026-11-05', '2026-11-06']);
  });

  it('draws money in each row currency, and refuses to draw several currencies on one scale', () => {
    const one = source({ k: 'String', v: 'Float64', currency: 'String' }, [
      ['a', 1200, 'EUR'],
      ['b', 10, 'EUR'],
    ]);
    show('<pt-bar-chart data="one" x="k" y="v" format="money:currency"></pt-bar-chart>', { one });
    // Axis labels in whole units; the tooltip with cents.
    // Axes are short, so their ticks keep even gaps.
    expect(lastChart().option.yAxis.axisLabel.formatter(1200)).toBe('€1.2K');
    expect(lastChart().option.tooltip.valueFormatter(1200)).toBe('€1,200.00');

    const mixed = source({ k: 'String', v: 'Float64', currency: 'String' }, [
      ['a', 1, 'EUR'],
      ['b', 2, 'USD'],
    ]);
    charts.length = 0;
    const el = show('<pt-bar-chart data="mixed" x="k" y="v" format="money:currency"></pt-bar-chart>', { mixed });
    expect(charts).toHaveLength(0);
    expect(text(el.querySelector('.pt-notice'))).toMatch(/^These amounts are in several currencies/);
  });

  it('says when there is nothing to draw or no chart library', () => {
    const empty = show('<pt-bar-chart data="e" x="k" y="v" title="Empty"></pt-bar-chart>', { e: source({ k: 'String', v: 'Int32' }, []) });
    expect(text(empty.querySelector('.pt-empty'))).toBe('No data for this selection.');
    window.echarts = undefined;
    const none = show('<pt-bar-chart data="by" x="campaign" y="sales"></pt-bar-chart>', { by: byCampaign });
    expect(text(none)).toBe('Charts are not available in this frame.');
  });

  it('tells the frame which bar is under the pointer, so it can be selected', () => {
    show('<pt-bar-chart data="by" x="campaign" y="sales,cost" data-pt-node="3"></pt-bar-chart>', { by: byCampaign });
    lastChart().fire('updateAxisPointer', { axesInfo: [{ axisDim: 'y', value: 0 }, { axisDim: 'x', value: 2 }] });
    send({ type: 'select-mode', on: true });
    click(lastChart().dom);
    expect(sent('select')[0]!['selection']).toMatchObject({ node: 3, text: '–', point: { label: '–', column: 'sales,cost', row: { campaign: null, sales: 20, cost: 3 } } });
    lastChart().fire('globalout');
    click(lastChart().dom);
    expect(sent('select')[1]!['selection']).not.toHaveProperty('point');
  });

  it('lets go of its chart when the page is drawn again, and says when its data was cut off', () => {
    const el = show('<pt-bar-chart data="by" x="campaign" y="sales"></pt-bar-chart>', { by: { ...byCampaign, truncated: true } });
    expect(text(el.querySelector('.pt-truncated'))).toBe('Showing the first 4 rows; the data source returned more.');
    const first = lastChart();
    show('<pt-bar-chart data="by" x="campaign" y="sales"></pt-bar-chart>', { by: byCampaign });
    expect(first.disposed).toBe(true);
    expect(lastChart().disposed).toBe(false);
  });
});

describe('pt-line-chart', () => {
  const daily = source({ day: 'Date', leads: 'Int32', spend: 'Float64', campaign: 'String', currency: 'String' }, [
    ['2026-11-05', 3, 10, 'A', 'EUR'],
    ['2026-11-05', 4, 12, 'B', 'EUR'],
    ['2026-11-06', 5, 8, 'A', 'EUR'],
    ['2026-11-06', 1, 2, null, 'EUR'],
  ]);

  it('draws a line per measure, named at its end when there are a few', () => {
    show('<pt-line-chart data="d" x="day" y="leads,spend" labels="Leads,Spend" title="Daily"></pt-line-chart>', { d: daily });
    const { option, dom } = lastChart();
    expect(option.xAxis.data).toEqual(['2026-11-05', '2026-11-06']);
    expect(option.xAxis.axisLabel.formatter('2026-11-05')).toBe(dateText({ day: 'numeric', month: 'short' }, 2026, 10, 5));
    expect(option.xAxis.axisPointer.label.formatter({ value: '2026-11-06' })).toBe(dateText({ day: 'numeric', month: 'short' }, 2026, 10, 6));
    // The rows of a day add up, as they do split by a series: none is dropped.
    expect(option.series.map((s: { name: string; data: unknown[] }) => [s.name, s.data])).toEqual([
      ['Leads', [7, 6]],
      ['Spend', [22, 10]],
    ]);
    expect(option.series[0].endLabel.show).toBe(true);
    // Room at the right for the longest name (40 to 120 px), and no legend repeating the names.
    expect(option.grid.right).toBeGreaterThanOrEqual(40);
    expect(option.grid.right).toBeLessThanOrEqual(120);
    expect(option.legend).toBeUndefined();
    expect(dom.getAttribute('aria-label')).toMatch(/^Line chart: Daily\. 2 points, from .+\. Leads: first 7, last 6, lowest 6 \(.+\), highest 7 \(.+\)\. Spend: /);
  });

  it('tells the frame the point under the pointer with the sums it draws', () => {
    show('<pt-line-chart data="d" x="day" y="leads,spend" data-pt-node="4"></pt-line-chart>', { d: daily });
    lastChart().fire('updateAxisPointer', { axesInfo: [{ axisDim: 'x', value: 0 }] });
    send({ type: 'select-mode', on: true });
    click(lastChart().dom);
    expect(sent('select')[0]!['selection']).toMatchObject({ node: 4, point: { column: 'leads,spend', row: { day: '2026-11-05', leads: 7, spend: 22 } } });
  });

  it('fills the area under a single line, and shows a lone point as a dot', () => {
    show('<pt-line-chart data="d" x="day" y="leads" area="true"></pt-line-chart>', { d: source({ day: 'Date', leads: 'Int32' }, [['2026-11-05', 3]]) });
    const { option, dom } = lastChart();
    expect(option.series[0]).toMatchObject({ showSymbol: true, areaStyle: { opacity: 0.12 } });
    expect(option.series[0].endLabel).toBeUndefined();
    expect(option.color).toEqual(['#257de0']);
    expect(dom.getAttribute('aria-label')).toMatch(/^Line chart\. One point, /);
  });

  it('splits one measure into a line per series value, the biggest first, the rest as Other', () => {
    const rows: (string | number | null)[][] = [];
    for (let i = 1; i <= 9; i++) rows.push(['2026-11-05', i, `c${i}`], ['2026-11-06', i, `c${i}`]);
    rows.push(['2026-11-06', 1, 'c1']);
    show('<pt-line-chart data="d" x="day" y="leads" series="campaign"></pt-line-chart>', { d: source({ day: 'Date', leads: 'Int32', campaign: 'String' }, rows) });
    const series = lastChart().option.series as { name: string; data: number[] }[];
    expect(series.map((s) => s.name)).toEqual(['c9', 'c8', 'c7', 'c6', 'c5', 'c4', 'c3', 'Other']);
    // Other adds up c2 and c1, whose second day has two rows.
    expect(series.at(-1)!.data).toEqual([3, 4]);

    show('<pt-line-chart data="d" x="day" y="leads" series="campaign"></pt-line-chart>', { d: daily });
    expect(lastChart().option.series.map((s: { name: string; data: unknown[] }) => [s.name, s.data])).toEqual([
      ['A', [3, 5]],
      ['B', [4, null]],
      ['–', [null, 1]],
    ]);
  });

  it('switches between measures, each in its own format', () => {
    const el = show('<pt-line-chart data="d" x="day" y="spend" choices="spend:Spend:money:EUR, leads:Leads:int"></pt-line-chart>', { d: daily });
    const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>('.pt-switch button'));
    expect(buttons.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['Spend', 'true'],
      ['Leads', 'false'],
    ]);
    const chart = lastChart();
    expect(chart.option.series[0].name).toBe('Spend');
    expect(chart.option.tooltip.valueFormatter(5)).toBe('€5.00');
    click(buttons[1]);
    expect(chart.option.series[0].name).toBe('Leads');
    expect(chart.option.tooltip.valueFormatter(5)).toBe('5');
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
  });

  it('says clearly when a choice names a column or a format that is not there', () => {
    const error = (choices: string) => failure(show(`<pt-line-chart data="d" x="day" y="spend" choices="${choices}"></pt-line-chart>`, { d: daily }));
    expect(error('nope:Nope')).toBe('choices: "nope" is not a column of the data source.');
    expect(error('spend:Spend:zzz')).toBe('choices: "zzz" is not a format.');
    expect(error('spend:Spend:money:price_currency')).toBe('choices: "price_currency" is not a column of the data source.');
  });

  it('draws no line of amounts in several currencies', () => {
    const mixed = source({ day: 'Date', v: 'Float64', currency: 'String' }, [
      ['2026-11-05', 1, 'EUR'],
      ['2026-11-06', 2, 'USD'],
    ]);
    const el = show('<pt-line-chart data="m" x="day" y="v" format="money:currency" title="Spend"></pt-line-chart>', { m: mixed });
    expect(lastChart().cleared).toBe(1);
    expect(text(el.querySelector('.pt-notice'))).toMatch(/^These amounts are in several currencies/);
    expect(lastChart().dom.getAttribute('aria-label')).toBe('Line chart: Spend.');
  });

  it('says when there is nothing to draw', () => {
    const el = show('<pt-line-chart data="d" x="day" y="leads"></pt-line-chart>', { d: source({ day: 'Date', leads: 'Int32' }, []) });
    expect(text(el.querySelector('.pt-empty'))).toBe('No data for this selection.');
  });
});

describe('pt-table', () => {
  const camp = source(
    {
      campaign: 'String',
      campaign_id: 'String',
      source: 'String',
      leads: 'Int32',
      spend: 'Float64',
      spend_prev: 'Float64',
      clicks: 'Int32',
      impressions: 'Int32',
      is_total: 'UInt8',
    },
    [
      ['Alpha', 'c-1', 'Google', 10, 1234.5, 1000, 5, 100, 0],
      ['Beta', 'c-2', 'Meta', 0, 150, 150, 15, 300, 0],
      ['Total', null, null, 10, 1384.5, 1150, 20, 400, 1],
    ],
  );

  it('lets people change the cells of an editable table, saving through the page, and says when it could not', async () => {
    const people = source({ ext: 'Int64', name: 'String', starts: 'String', hours: 'Float64' }, [
      [1001, 'Ana', '09:00', 8],
      [1002, 'Luis', null, null],
    ]);
    const edits = { schedules: { key: ['ext'], columns: ['starts', 'hours'] } };
    const el = show('<pt-table data="people" edit="schedules" headers="Ext,Name,Starts,Hours"></pt-table>', { people }, { edits });
    const cell = (row: number, col: number) => el.querySelectorAll('tbody tr')[row]!.children[col] as HTMLElement;
    // Only the columns the page lets change are fields; the key and the rest are as always.
    expect([0, 1, 2, 3].map((c) => cell(0, c).classList.contains('pt-editable'))).toEqual([false, false, true, true]);
    // The cell stays a cell of the table; the button that opens it is inside, saying what it changes.
    expect(cell(0, 2).getAttribute('role')).toBeNull();
    const button = (row: number) => cell(row, 2).querySelector<HTMLElement>('[role="button"]')!;
    expect(button(0).getAttribute('aria-label')).toBe('Change Starts: 09:00');
    expect(button(1).getAttribute('aria-label')).toBe('Change Starts: —');
    expect(button(0).tabIndex).toBe(0);

    // Escape leaves it as it was.
    click(cell(0, 2));
    let input = cell(0, 2).querySelector('input')!;
    expect(input.value).toBe('09:00');
    key(input, { key: 'Escape' });
    expect(text(cell(0, 2))).toBe('09:00');
    expect(sent('data-edit')).toEqual([]);

    // Enter saves: the frame asks the page, which answers.
    click(cell(1, 2));
    input = cell(1, 2).querySelector('input')!;
    input.value = '10:00';
    key(input, { key: 'Enter' });
    const [asked] = sent('data-edit');
    expect(asked).toEqual({ type: 'data-edit', id: expect.any(Number), name: 'schedules', key: { ext: 1002 }, values: { starts: '10:00' } });
    expect(text(cell(1, 2).querySelector('.pt-edit-note'))).toBe('Saving…');
    expect(input.disabled).toBe(true);
    send({ type: 'data-edit-done', id: asked!['id'], ok: false, error: '"x" is not a value of "starts".' });
    await vi.waitFor(() => expect(text(cell(1, 2).querySelector('.pt-edit-note'))).toBe('"x" is not a value of "starts".'));
    expect(input.disabled).toBe(false);
    key(input, { key: 'Enter' });
    const again = sent('data-edit')[1]!;
    send({ type: 'data-edit-done', id: again['id'], ok: true });
    await vi.waitFor(() => expect(cell(1, 2).querySelector('input')).toBeNull());
    expect(text(cell(1, 2))).toBe('10:00');
    expect(button(1).getAttribute('aria-label')).toBe('Change Starts: 10:00');
    expect(document.activeElement).toBe(button(1));
    // From the keyboard too.
    key(button(0), { key: 'Enter' });
    expect(cell(0, 2).querySelector('input')).not.toBeNull();

    // The page drawn again (its data came) while someone types: the box opens again with what they typed,
    // and the box taken away saves nothing.
    key(cell(0, 2).querySelector('input')!, { key: 'Escape' });
    click(cell(0, 3));
    cell(0, 3).querySelector('input')!.value = '18:3';
    cell(0, 3).querySelector('input')!.dispatchEvent(new Event('input', { bubbles: true }));
    const askedBefore = sent('data-edit').length;
    const redrawn = show('<pt-table data="people" edit="schedules" headers="Ext,Name,Starts,Hours"></pt-table>', { people }, { edits });
    await vi.waitFor(() => expect(redrawn.querySelector<HTMLInputElement>('tbody tr td:nth-child(4) input')?.value).toBe('18:3'));
    expect(document.activeElement).toBe(redrawn.querySelector('tbody tr td:nth-child(4) input'));
    await new Promise((r) => setTimeout(r, 10));
    expect(sent('data-edit')).toHaveLength(askedBefore);

    // Someone who may not change data gets no edits from the page: a plain table.
    const plain = show('<pt-table data="people" edit="schedules"></pt-table>', { people });
    expect(plain.querySelector('.pt-editable')).toBeNull();
  });

  it('makes the cells of one column links that set the filters of the page from their row', () => {
    const el = show('<pt-table data="camp" columns="campaign, source, leads" click-filters="person:campaign_id, channel:source" click-tab="person"></pt-table>', { camp });
    const links = Array.from(el.querySelectorAll<HTMLElement>('tbody .pt-filter-link'));
    // The first column shown, on every row with a value there.
    expect(links.map(text)).toEqual(['Alpha', 'Beta', 'Total']);
    expect(links[0]!.closest('td')).toBe(el.querySelector('tbody tr')!.children[0]);
    click(links[1]);
    expect(sent('filter')).toEqual([{ type: 'filter', values: { person: 'c-2', channel: 'Meta' }, tab: 'person' }]);
    // Another column, without a tab.
    const other = show('<pt-table data="camp" columns="campaign, source" click-filters="channel:source" click-column="source"></pt-table>', { camp });
    expect(Array.from(other.querySelectorAll('tbody .pt-filter-link')).map(text)).toEqual(['Google', 'Meta']);
    // A column the data does not have says so.
    expect(failure(show('<pt-table data="camp" click-filters="person:nowhere"></pt-table>', { camp }))).toMatch(/nowhere/);
  });

  it('shows every column by default, numbers aligned right, under its title', () => {
    const el = show('<pt-table data="camp" title="Campaigns"></pt-table>', { camp });
    const headers = Array.from(el.querySelectorAll('th'));
    expect(headers.map(text)).toEqual(['campaign', 'campaign_id', 'source', 'leads', 'spend', 'spend_prev', 'clicks', 'impressions', 'is_total']);
    expect(headers.map((h) => h.className)).toEqual(['', '', '', 'num', 'num', 'num', 'num', 'num', 'num']);
    expect(cells(el)[0]).toEqual(['Alpha', 'c-1', 'Google', '10', '1,234.5', '1,000', '5', '100', '0']);
    expect(el.querySelector('table')!.getAttribute('aria-labelledby')).toBe(el.querySelector('.pt-component-title')!.id);
    expect(el.querySelector('.pt-table-paging')).toBeNull();
  });

  it('formats, labels and decorates the columns it is told to', () => {
    const el = show(
      `<pt-table data="camp" columns="campaign,source,leads,spend" headers="Campaign,Source,Leads" formats="spend:money:EUR, leads:int"
        chips="source" details="campaign:campaign_id" highlight="leads == 0" where="is_total == 0" compare="spend:spend_prev:down" dense="true"></pt-table>`,
      { camp },
    );
    expect(el.querySelector('.pt-table')!.className).toBe('pt-table pt-dense');
    expect(Array.from(el.querySelectorAll('th')).map(text)).toEqual(['Campaign', 'Source', 'Leads', 'spend']);
    const [alpha, beta] = Array.from(el.querySelectorAll('tbody tr'));
    expect(text(alpha!.querySelector('.chip'))).toBe('Google');
    expect(text(alpha!.querySelector('.pt-cell-sub'))).toBe('c-1');
    expect(alpha!.className).toBe('');
    expect(beta!.className).toBe('pt-highlight');
    const spend = alpha!.children[3]!;
    expect(spend.firstChild!.textContent).toBe('€1,234.50');
    expect(spend.querySelector('.pt-delta')!.className).toBe('pt-delta bad');
    // No change, no sign of one.
    expect(beta!.children[3]!.querySelector('.pt-delta')!.className).toBe('pt-delta flat');
    expect(el.querySelectorAll('tbody tr')).toHaveLength(2);
  });

  it('keeps total rows at the bottom, and adds a total row with ratios of the sums', () => {
    const el = show(
      `<pt-table data="camp" columns="campaign,clicks,impressions,ctr,spend,cpc" total-row="is_total == 1"
        totals="clicks,impressions,spend" ratios="ctr=clicks/impressions*100, cpc=spend/clicks" totals-label="Total ({n} campaigns)"
        formats="ctr:pct, cpc:money:EUR, spend:int"></pt-table>`,
      { camp },
    );
    expect(cells(el)).toEqual([
      ['Alpha', '5', '100', '–', '1,235', '–'],
      ['Beta', '15', '300', '–', '150', '–'],
    ]);
    expect(cells(el, 'tfoot tr')).toEqual([
      ['Total', '20', '400', '–', '1,385', '–'],
      ['Total (2 campaigns)', '20', '400', '5.0%', '1,385', '€69.23'],
    ]);
    expect(Array.from(el.querySelectorAll('tfoot tr')).every((tr) => tr.classList.contains('pt-total'))).toBe(true);
  });

  it('never adds up money in several currencies, and keeps the currency of a single one', () => {
    const money = (currencies: string[]) =>
      show('<pt-table data="m" columns="k,amount,share" totals="amount,n" ratios="share=amount/n" formats="amount:money:currency, share:money:currency"></pt-table>', {
        m: source({ k: 'String', amount: 'Float64', n: 'Int32', currency: 'String' }, currencies.map((c, i) => [`k${i}`, 10 * (i + 1), 2, c])),
      });
    expect(cells(money(['EUR', 'EUR']), 'tfoot tr')).toEqual([['Total (2 rows)', '€30.00', '€7.50']]);
    expect(cells(money(['EUR', 'USD']), 'tfoot tr')).toEqual([['Total (2 rows)', 'Mixed currencies', '–']]);
  });

  it('sorts by a column when its header is pressed: numbers largest first, text from A', () => {
    const el = show('<pt-table data="camp" columns="campaign,leads" where="is_total == 0"></pt-table>', { camp });
    const [byName, byLeads] = Array.from(el.querySelectorAll<HTMLButtonElement>('th button'));
    const order = () => cells(el).map((r) => r[0]);
    click(byLeads);
    expect(order()).toEqual(['Alpha', 'Beta']);
    expect(byLeads!.parentElement!.getAttribute('aria-sort')).toBe('descending');
    expect(text(byLeads!.querySelector('.pt-sort'))).toBe('▼');
    click(byLeads);
    expect(order()).toEqual(['Beta', 'Alpha']);
    expect(byLeads!.parentElement!.getAttribute('aria-sort')).toBe('ascending');
    click(byName);
    expect(order()).toEqual(['Alpha', 'Beta']);
    expect(byName!.parentElement!.getAttribute('aria-sort')).toBe('ascending');
    expect(byLeads!.parentElement!.getAttribute('aria-sort')).toBe('none');
  });

  it('searches the rows once typing pauses, in shown columns and their details', () => {
    vi.useFakeTimers();
    const el = show('<pt-table data="camp" columns="campaign,leads" details="campaign:campaign_id" search="true"></pt-table>', { camp });
    const input = el.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(input.getAttribute('aria-label')).toBe('Search the table');
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    type('C-2');
    expect(el.querySelectorAll('tbody tr')).toHaveLength(3);
    vi.advanceTimersByTime(150);
    expect(cells(el).map((r) => r[0])).toEqual(['Betac-2']);
    type('zzz');
    vi.advanceTimersByTime(150);
    expect(cells(el)).toEqual([['No rows match the search.']]);
  });

  it('shows rows a page at a time, up to a cap past which it points to the CSV', () => {
    const rows = (n: number) => source({ n: 'Int32' }, Array.from({ length: n }, (_, i) => [i]));
    const few = show('<pt-table data="r" max-rows="2"></pt-table>', { r: rows(5) });
    expect(few.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(text(few.querySelector('.pt-table-paging span'))).toBe('Showing 2 of 5 rows.');
    click(few.querySelector('.pt-table-more'));
    expect(few.querySelectorAll('tbody tr')).toHaveLength(5);
    expect(few.querySelector('.pt-table-paging')).toBeNull();

    const many = show('<pt-table data="r"></pt-table>', { r: rows(1100) });
    const more = many.querySelector<HTMLButtonElement>('.pt-table-more')!;
    expect(more.textContent).toBe('Show 200 more');
    for (let i = 0; i < 5; i++) click(more);
    expect(many.querySelectorAll('tbody tr')).toHaveLength(1000);
    expect(text(many.querySelector('.pt-table-paging span'))).toBe('Showing the first 1,000 of 1,100 rows. Download the CSV to see them all.');
    expect(more.hidden).toBe(true);
    const csv = many.querySelector<HTMLButtonElement>('.pt-table-paging .pt-link')!;
    expect(csv.hidden).toBe(false);
    click(csv);
    // What the table has, all of it: not only the rows drawn so far.
    expect(sent('download')).toMatchObject([{ type: 'download', source: 'r', view: { columns: ['n'], headers: ['n'] } }]);
    expect((sent('download')[0] as { view: { rows: unknown[][] } }).view.rows).toHaveLength(1100);
  });

  it('offers its data as CSV when asked to', () => {
    const el = show('<pt-table data="camp" download="true"></pt-table>', { camp });
    click(el.querySelector('.pt-table-tools .pt-link'));
    expect(sent('download')).toMatchObject([{ type: 'download', source: 'camp' }]);
  });

  it('downloads what it shows: the rows its search keeps, in its order, with its columns and headers', () => {
    vi.useFakeTimers();
    const el = show('<pt-table data="camp" columns="campaign,leads" headers="Campaign,Leads" where="is_total == 0" search="true" download="true"></pt-table>', { camp });
    // Sorted by leads, fewest first (a number column sorts from the largest on the first click).
    const leads = [...el.querySelectorAll<HTMLButtonElement>('thead button')].find((b) => b.textContent?.startsWith('Leads'))!;
    click(leads);
    click(leads);
    click(el.querySelector('.pt-table-tools .pt-link'));
    expect(sent('download').at(-1)).toEqual({
      type: 'download',
      source: 'camp',
      view: { columns: ['campaign', 'leads'], headers: ['Campaign', 'Leads'], rows: [['Beta', 0], ['Alpha', 10]] },
    });
    const input = el.querySelector<HTMLInputElement>('input[type="search"]')!;
    input.value = 'alp';
    input.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(150);
    click(el.querySelector('.pt-table-tools .pt-link'));
    expect((sent('download').at(-1) as { view: { rows: unknown[][] } }).view.rows).toEqual([['Alpha', 10]]);
  });

  it('opens a detail list from the figures of some columns, with inputs from the row', () => {
    const el = show(
      `<pt-table data="camp" columns="campaign,source,leads,clicks" where="is_total == 0" drill="people"
        drill-cells="leads:all, clicks:clicked" drill-row="campaign_ref:campaign_id, source" drill-param="stage" headers="Campaign,Source,Leads"></pt-table>`,
      { camp },
    );
    const [alpha, beta] = Array.from(el.querySelectorAll('tbody tr'));
    click(alpha!.children[2]!.querySelector('.pt-drill'));
    click(beta!.children[3]!.querySelector('.pt-drill'));
    expect(sent('drill')).toEqual([
      { type: 'drill', name: 'people', inputs: { campaign_ref: 'c-1', source: 'Google', stage: 'all' }, title: 'Leads · Alpha · Google' },
      { type: 'drill', name: 'people', inputs: { campaign_ref: 'c-2', source: 'Meta', stage: 'clicked' }, title: 'clicks · Beta · Meta' },
    ]);
    // A zero opens nothing.
    expect(beta!.children[2]!.querySelector('.pt-drill')).toBeNull();
  });

  it('says clearly which attribute is wrong instead of drawing a blank', () => {
    const error = (attrs: string) => failure(show(`<pt-table data="camp" ${attrs}></pt-table>`, { camp }));
    expect(error('formats="spend"')).toBe('formats: "spend" is not valid. Write pairs separated by a colon, e.g. revenue:money.');
    expect(error('formats="spend:zzz"')).toBe('formats: "zzz" is not a format.');
    expect(error('formats="spend:money:currency"')).toBe('formats: "currency" is not a column of the data source.');
    expect(error('details="campaign:nope"')).toBe('details: "nope" is not a column of the data source.');
    expect(error('totals="clicks" ratios="ctr=clicks/impressions"')).toMatch(/^ratios: "ctr=clicks\/impressions" is not valid/);
    expect(error('compare="spend:spend_prev:sideways"')).toMatch(/^compare: "spend:spend_prev:sideways" is not valid/);
    expect(error('compare="spend"')).toMatch(/^compare: "spend" is not valid/);
    expect(error('drill="x" drill-row="nope"')).toBe('drill-row: "nope" is not a column of the data source.');
  });

  it('leaves alone a format for a column its data does not have: tables often share one list of formats', () => {
    const el = show('<pt-table data="camp" columns="campaign,spend" formats="spend:dec2, impressions:int, share:pct"></pt-table>', { camp });
    expect(el.querySelector('.pt-error')).toBeNull();
    expect(el.querySelectorAll('tbody tr').length).toBeGreaterThan(0);
  });

  it('marks each cell as a data point a person can select', () => {
    const el = show('<pt-table data="camp" columns="campaign,leads" headers="Campaign,Leads" data-pt-node="9"></pt-table>', { camp });
    send({ type: 'select-mode', on: true });
    click(el.querySelectorAll('tbody td')[3]);
    expect(sent('select')[0]!['selection']).toMatchObject({ node: 9, text: '0', point: { column: 'leads', label: 'Leads', row: { campaign: 'Beta', leads: 0 } } });
  });

  it('says when it has no rows, and when its data was cut off', () => {
    const empty = show('<pt-table data="e" columns="a,b"></pt-table>', { e: source({ a: 'String', b: 'Int32' }, []) });
    const td = empty.querySelector('tbody td')!;
    expect(td.textContent).toBe('No data for this selection.');
    expect(td.getAttribute('colspan')).toBe('2');
    const cut = show('<pt-table data="c"></pt-table>', { c: source({ a: 'Int32' }, [[1]], true) });
    expect(text(cut.querySelector('.pt-truncated'))).toBe('Showing the first 1 rows; the data source returned more.');
  });
});

describe('pt-tree', () => {
  const levels = source({ stage: 'String', status: 'String', leads: 'Int32', currency: 'String' }, [
    ['Contacted', 'Won', 30, 'EUR'],
    ['Contacted', 'Lost', 10, 'EUR'],
    ['New', null, 60, 'EUR'],
    ['constructor', '__proto__', 0, 'EUR'],
  ]);
  const rowsOf = (el: Element) => cells(el).map((r) => r.slice(0, 4));

  it('adds up each level, with its share of the total and of its parent', () => {
    const el = show('<pt-tree data="l" levels="stage,status" value="leads" root="All leads" headers="Level,Leads"></pt-tree>', { l: levels });
    expect(Array.from(el.querySelectorAll('th')).map(text)).toEqual(['Level', 'Leads', '% of total', '% of parent', '']);
    // Labels such as "constructor" and "__proto__" are labels like any other.
    expect(rowsOf(el)).toEqual([
      ['All leads', '100', '100.0%', ''],
      ['Contacted', '40', '40.0%', '40.0%'],
      ['Won', '30', '30.0%', '75.0%'],
      ['Lost', '10', '10.0%', '25.0%'],
      ['New', '60', '60.0%', '60.0%'],
      ['constructor', '0', '0.0%', '0.0%'],
      ['__proto__', '0', '0.0%', '–'],
    ]);
    // A plain table has no row levels: each level below the top is read out before its label.
    expect(el.querySelectorAll('tr[aria-level]')).toHaveLength(0);
    expect(Array.from(el.querySelectorAll('tbody tr')).map((tr) => tr.querySelector('.pt-sr-only')?.textContent ?? '')).toEqual(['', 'Level 2, ', 'Level 3, ', 'Level 3, ', 'Level 2, ', 'Level 2, ', 'Level 3, ']);
    // Without a root row, the top level has no parent share.
    const bare = show('<pt-tree data="l" levels="stage,status" value="leads"></pt-tree>', { l: levels });
    expect(rowsOf(bare)[0]).toEqual(['Contacted', '40', '40.0%', '']);
    // Open branches show it on their fold button (a chevron the style sheet turns).
    expect(Array.from(el.querySelectorAll('tbody .pt-tree-toggle')).map((b) => b.classList.contains('open'))).toEqual([true, true, true]);
  });

  it('colors each branch apart, and its children in a lighter shade of it, with or without a root row', () => {
    const fills = (root: string) =>
      Array.from(show(`<pt-tree data="l" levels="stage,status" value="leads" ${root}></pt-tree>`, { l: levels }).querySelectorAll<HTMLElement>('.pt-tree-fill')).map((f) => [
        f.style.background,
        f.style.opacity,
        f.style.width,
      ]);
    const branches = [
      ['rgb(37, 125, 224)', '', '40%'],
      ['rgb(37, 125, 224)', '0.65', '30%'],
      ['rgb(37, 125, 224)', '0.65', '10%'],
      ['rgb(244, 114, 48)', '', '60%'],
    ];
    expect(fills('').slice(0, 4)).toEqual(branches);
    // The root row is the page's accent; the branches below it look the same as without it.
    const rooted = fills('root="All"');
    expect(rooted[0]).toEqual(['', '', '100%']);
    expect(rooted.slice(1, 5)).toEqual(branches);
  });

  it('folds and unfolds levels, keeping the focus on the button pressed', () => {
    const el = show('<pt-tree data="l" levels="stage,status" value="leads" open-levels="1"></pt-tree>', { l: levels });
    const labels = () => cells(el).map((r) => r[0]);
    expect(labels()).toEqual(['Contacted', 'New', 'constructor']);
    expect(Array.from(el.querySelectorAll('tbody .pt-tree-toggle')).map((b) => b.classList.contains('open'))).toEqual([false, false]);
    const toggle = el.querySelector<HTMLButtonElement>('tbody button')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Expand Contacted');
    click(toggle);
    expect(labels()).toEqual(['Contacted', 'Won', 'Lost', 'New', 'constructor']);
    expect(document.activeElement!.getAttribute('aria-label')).toBe('Collapse Contacted');
    const [openAll, closeAll] = Array.from(el.querySelectorAll<HTMLButtonElement>('.pt-tree-tools button'));
    click(openAll);
    expect(labels()).toHaveLength(6);
    click(closeAll);
    expect(labels()).toEqual(['Contacted', 'New', 'constructor']);
  });

  it('opens a detail list with the value of each level down to the one clicked', () => {
    const el = show('<pt-tree data="l" levels="stage,status" value="leads" drill="people"></pt-tree>', { l: levels });
    const won = Array.from(el.querySelectorAll('tbody tr')).find((tr) => text(tr.firstElementChild) === 'Won')!;
    click(won.querySelector('.pt-drill'));
    expect(sent('drill')).toEqual([{ type: 'drill', name: 'people', inputs: { stage: 'Contacted', status: 'Won' }, title: 'Won' }]);
    // A level with nothing in it opens nothing.
    expect(Array.from(el.querySelectorAll('tbody tr')).find((tr) => text(tr.firstElementChild) === '__proto__')!.querySelector('.pt-drill')).toBeNull();
  });

  it('shows no shares or bars for totals that mix currencies', () => {
    const mixed = source({ stage: 'String', amount: 'Float64', currency: 'String' }, [
      ['A', 10, 'EUR'],
      ['A', 5, 'EUR'],
      ['B', 20, 'USD'],
    ]);
    const el = show('<pt-tree data="m" levels="stage" value="amount" format="money:currency" root="All"></pt-tree>', { m: mixed });
    expect(rowsOf(el)).toEqual([
      ['All', 'Mixed currencies', '–', ''],
      ['A', '€15.00', '–', '–'],
      ['B', '$20.00', '–', '–'],
    ]);
    expect(el.querySelector('.pt-tree-track')).toBeNull();
  });

  it('says when it has no rows, and that its totals are partial when the data was cut off', () => {
    const empty = show('<pt-tree data="e" levels="a" value="v" title="Funnel"></pt-tree>', { e: source({ a: 'String', v: 'Int32' }, []) });
    expect(text(empty.querySelector('.pt-empty'))).toBe('No data for this selection.');
    const cut = show('<pt-tree data="l" levels="stage" value="leads"></pt-tree>', { l: { ...levels, truncated: true } });
    expect(text(cut.querySelector('.pt-truncated'))).toBe('Computed from the first 4 rows only; the data source returned more.');
  });
});

describe('charts for keyboards and screen readers', () => {
  it('offer their numbers as a table and their points with the arrow keys', () => {
    const sales = source({ day: 'String', sales: 'Int32' }, [
      ['Mon', 3],
      ['Tue', 5],
    ]);
    const el = show('<pt-bar-chart data="sales" x="day" y="sales" title="Sales"></pt-bar-chart>', { sales });
    const toggle = el.querySelector<HTMLButtonElement>('.pt-data-view button')!;
    expect(text(toggle)).toBe('Show the data as a table');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    expect(cells(el, '.pt-data-table tbody tr')).toEqual([
      ['Mon', '3'],
      ['Tue', '5'],
    ]);
    expect(text(toggle)).toBe('Hide the table');
    const host = el.querySelector<HTMLElement>('.pt-chart')!;
    expect(host.tabIndex).toBe(0);
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(lastChart().actions.at(-1)).toEqual({ type: 'showTip', seriesIndex: 0, dataIndex: 1 });
  });

  it('give the items of scatters, histograms, heat maps, flows and treemaps the same way', () => {
    /** Opens a chart's table, and steps to its item n (from 1) with the arrow keys: its rows, and where its tooltip went. */
    const tour = (el: HTMLElement, n: number) => {
      el.querySelector<HTMLButtonElement>('.pt-data-view button')!.click();
      const host = el.querySelector<HTMLElement>('.pt-chart')!;
      expect(host.tabIndex).toBe(0);
      for (let i = 0; i < n; i++) host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      return { rows: cells(el, '.pt-data-table tbody tr'), tip: lastChart().actions.at(-1) };
    };
    const points = source({ name: 'String', spend: 'Int32', leads: 'Int32', team: 'String' }, [
      ['North', 10, 3, 'A'],
      ['South', 20, 5, 'B'],
      ['East', 30, 4, 'A'],
    ]);
    // Group A first (it has more points), then B: the tooltip goes to the second group's first point.
    expect(tour(show('<pt-scatter data="p" x="spend" y="leads" label="name" series="team"></pt-scatter>', { p: points }), 3)).toEqual({
      rows: [
        ['A · North', '10', '3'],
        ['A · East', '30', '4'],
        ['B · South', '20', '5'],
      ],
      tip: { type: 'showTip', seriesIndex: 1, dataIndex: 0 },
    });
    const values = source({ v: 'Int32' }, [[1], [2], [2], [9]]);
    const histogram = tour(show('<pt-histogram data="v" value="v" bins="2"></pt-histogram>', { v: values }), 1);
    expect(histogram.rows.map((r) => r[1])).toEqual(['3', '1']);
    expect(histogram.tip).toEqual({ type: 'showTip', seriesIndex: 0, dataIndex: 0 });
    const grid = source({ day: 'String', hour: 'String', calls: 'Int32' }, [
      ['Tue', '10', 4],
      ['Mon', '10', 2],
      ['Mon', '09', 1],
    ]);
    // Row by row, as drawn (text in the order it came); the tooltip goes to the cell's place in the chart's data.
    expect(tour(show('<pt-heatmap data="g" x="hour" y="day" value="calls"></pt-heatmap>', { g: grid }), 1)).toEqual({
      rows: [
        ['Tue · 10', '4'],
        ['Mon · 10', '2'],
        ['Mon · 09', '1'],
      ],
      tip: { type: 'showTip', seriesIndex: 0, dataIndex: 0 },
    });
    const flows = source({ a: 'String', b: 'String', n: 'Int32' }, [
      ['Visit', 'Lead', 50],
      ['Lead', 'Sale', 10],
      ['Visit', 'Gone', 40],
    ]);
    expect(tour(show('<pt-sankey data="f" from="a" to="b" value="n"></pt-sankey>', { f: flows }), 2)).toEqual({
      rows: [
        ['Visit', '–', '90'],
        ['Lead', '50', '10'],
        ['Gone', '40', '–'],
        ['Sale', '10', '–'],
      ],
      tip: { type: 'showTip', seriesIndex: 0, dataIndex: 1 },
    });
    const parts = source({ region: 'String', city: 'String', n: 'Int32' }, [
      ['North', 'Oslo', 6],
      ['North', 'Bergen', 2],
      ['South', 'Rome', 4],
    ]);
    // Each region before its cities; the chart counts its own root first.
    expect(tour(show('<pt-treemap data="t" parent="region" group="city" value="n"></pt-treemap>', { t: parts }), 3)).toEqual({
      rows: [
        ['North', '8', '66.7%'],
        ['North · Oslo', '6', '50.0%'],
        ['North · Bergen', '2', '16.7%'],
        ['South', '4', '33.3%'],
        ['South · Rome', '4', '33.3%'],
      ],
      tip: { type: 'showTip', seriesIndex: 0, dataIndex: 3 },
    });
  });
});
