import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../web/frame/runtime';
import '../../../plugins/core/index.js';
import { charts, fakeEcharts, lastChart } from './fake-echarts';
import { click, draw, listen, page, send, source, text } from './harness';

/*
 * The team's calendar on time charts (FEAT-13): events="on" marks the days the team wrote down, as a dotted line on
 * a day and a band over days, named on hover, in the chart's description and in its table. A page without events
 * (a share link, an embed, paper) marks none.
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

const days = source({ day: 'Date', orders: 'Int32' }, [
  ['2026-12-01', 10],
  ['2026-12-02', 12],
  ['2026-12-03', 30],
  ['2026-12-04', 14],
  ['2026-12-05', 11],
]);
const EVENTS = [
  { day: '2026-12-02', end_day: '2026-12-04', label: 'Winter sale', kind: 'campaign' },
  { day: '2026-12-03', end_day: null, label: 'App launch', kind: 'launch' },
  { day: '2027-02-01', end_day: null, label: 'Later on', kind: 'note' },
];

function show(html: string, data: Record<string, unknown>, more: Record<string, unknown> = {}) {
  draw(`<section data-block="b">${html}</section>`, { data, ...more });
  return page()!.querySelector<HTMLElement>('.pt-component')!;
}

type Mark = { xAxis?: number; yAxis?: number; name?: string; label?: { formatter: string; show: boolean } };

describe('events on a line chart', () => {
  it('marks a day with a line and days with a band, named on hover; those outside the chart are left out', () => {
    show('<pt-line-chart data="days" x="day" y="orders" events="on"></pt-line-chart>', { days }, { events: EVENTS });
    const s = lastChart().option.series[0];
    expect(s.markLine.data.map((m: Mark) => [m.xAxis, m.name, m.label?.show])).toEqual([[2, 'App launch', false]]);
    expect(s.markLine.silent).toBe(false);
    expect(s.markArea.data.map((band: Mark[]) => [band[0]!.xAxis, band[1]!.xAxis, band[0]!.name])).toEqual([[1, 3, 'Winter sale']]);
    expect(lastChart().getDom().getAttribute('aria-label')).toMatch(/Events marked: Winter sale \(.+ – .+\); App launch \(.+\)\.$/);
  });

  it('lists them in the chart’s table, beside the day they fall on', () => {
    const el = show('<pt-line-chart data="days" x="day" y="orders" events="on"></pt-line-chart>', { days }, { events: EVENTS });
    click(el.querySelector('.pt-data-view button'));
    const rows = Array.from(el.querySelectorAll('.pt-data-table tr')).map((tr) => Array.from(tr.children).map(text));
    expect(rows[0]).toEqual(['', 'orders', 'Events']);
    expect(rows.slice(1).map((r) => r[2])).toEqual(['', 'Winter sale', 'Winter sale; App launch', 'Winter sale', '']);
  });

  it('marks only the kinds asked for, keeps a target beside them, and marks nothing without the attribute or the events', () => {
    show('<pt-line-chart data="days" x="day" y="orders" events="launch" target="25"></pt-line-chart>', { days }, { events: EVENTS });
    const s = lastChart().option.series[0];
    expect(s.markLine.data.map((m: Mark) => m.yAxis ?? m.name)).toEqual([25, 'App launch']);
    expect(s.markArea).toBeUndefined();
    show('<pt-line-chart data="days" x="day" y="orders"></pt-line-chart>', { days }, { events: EVENTS });
    expect(lastChart().option.series[0].markLine).toBeUndefined();
    // A share link sends no events: nothing is marked, and nothing is said.
    show('<pt-line-chart data="days" x="day" y="orders" events="on"></pt-line-chart>', { days });
    expect(lastChart().option.series[0].markLine).toBeUndefined();
    expect(lastChart().getDom().getAttribute('aria-label')).not.toMatch(/Events/);
  });

  it('puts a day on the month it falls in', () => {
    const months = source({ month: 'Date', sales: 'Int32' }, [
      ['2026-10-01', 5],
      ['2026-11-01', 7],
      ['2026-12-01', 9],
    ]);
    show('<pt-line-chart data="months" x="month" y="sales" events="on"></pt-line-chart>', { months }, { events: [{ day: '2026-11-17', end_day: null, label: 'Outage', kind: 'incident' }] });
    expect(lastChart().option.series[0].markLine.data.map((m: Mark) => m.xAxis)).toEqual([1]);
  });
});

describe('events on bars and combined charts', () => {
  it('marks the bars of dates in order, not bars sorted by their value', () => {
    show('<pt-bar-chart data="days" x="day" y="orders" events="on"></pt-bar-chart>', { days }, { events: EVENTS });
    expect(lastChart().option.series[0].markLine.data.map((m: Mark) => m.xAxis)).toEqual([2]);
    show('<pt-bar-chart data="days" x="day" y="orders" sort="desc" events="on"></pt-bar-chart>', { days }, { events: EVENTS });
    expect(lastChart().option.series[0].markLine).toBeUndefined();
  });

  it('marks a horizontal bar chart on its axis of categories', () => {
    show('<pt-bar-chart data="days" x="day" y="orders" orientation="horizontal" events="launch"></pt-bar-chart>', { days }, { events: EVENTS });
    expect(lastChart().option.series[0].markLine.data.map((m: Mark) => [m.yAxis, m.xAxis])).toEqual([[2, undefined]]);
  });

  it('marks a combined chart', () => {
    show('<pt-combo-chart data="days" x="day" bars="orders" lines="orders" events="campaign"></pt-combo-chart>', { days }, { events: EVENTS });
    expect(lastChart().option.series[0].markArea.data.map((band: Mark[]) => [band[0]!.xAxis, band[1]!.xAxis])).toEqual([[1, 3]]);
  });
});
