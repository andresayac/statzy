import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../web/frame/runtime';
import '../../../plugins/core/index.js';
import { charts, fakeEcharts } from './fake-echarts';
import { click, draw, listen, page, send, sent, source, text } from './harness';

/*
 * The core plugin's components drawn as lists and rows rather than charts:
 * a ranking (pt-leaderboard), parts of a whole (pt-breakdown), two values per
 * row on one scale (pt-dumbbell) and a bridge between two totals (pt-waterfall).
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

function show(html: string, data: Record<string, unknown>, more: Record<string, unknown> = {}) {
  draw(`<section data-block="b">${html}</section>`, { data, ...more });
  return page()!.querySelector<HTMLElement>('.pt-component')!;
}

const all = (el: Element, selector: string) => Array.from(el.querySelectorAll<HTMLElement>(selector));
const part = (el: Element, selector: string) => text(el.querySelector(selector));
/** A percentage of a style, to one decimal: positions are worked out, not written. */
const pct = (value: string) => Number(parseFloat(value).toFixed(1));
const FAILED = 'This component failed to draw: ';

describe('pt-leaderboard', () => {
  const agents = source({ agent: 'String', team: 'String', sales: 'Int32', before: 'Nullable(Int32)' }, [
    ['Ana', 'North', 50, 40],
    ['Luis', 'South', 100, 120],
    ['Marta', 'North', 30, 45],
    ['Pedro', 'West', 20, null],
  ]);
  const names = (el: Element) => all(el, '.pt-leader-name').map(text);

  it('ranks the rows by their value, the largest first, with a bar against the first of the list', () => {
    const el = show('<pt-leaderboard data="agents" name="agent" subtitle="team" value="sales" share title="Sales"></pt-leaderboard>', { agents });
    expect(part(el, '.pt-component-title')).toBe('Sales');
    expect(el.querySelector('.pt-leader')!.tagName).toBe('OL');
    expect(all(el, '.pt-leader-row').map((r) => ['.pt-leader-rank', '.pt-leader-name', '.pt-leader-sub', '.pt-leader-value', '.pt-leader-share'].map((s) => part(r, s)))).toEqual([
      ['1', 'Luis', 'South', '100', '50.0%'],
      ['2', 'Ana', 'North', '50', '25.0%'],
      ['3', 'Marta', 'North', '30', '15.0%'],
      ['4', 'Pedro', 'West', '20', '10.0%'],
    ]);
    expect(all(el, '.pt-leader-track > span').map((b) => b.style.width)).toEqual(['100%', '50%', '30%', '20%']);
    // The list numbers its rows for screen readers; the number drawn is not read twice.
    expect(el.querySelector('.pt-leader-rank')!.getAttribute('aria-hidden')).toBe('true');
    expect(text(el.querySelector('.pt-leader-row'))).toBe('1 Luis South 100 50.0%');
  });

  it('puts the smallest first with sort="asc" and keeps the order of the rows with none', () => {
    expect(names(show('<pt-leaderboard data="agents" name="agent" value="sales" sort="asc"></pt-leaderboard>', { agents }))).toEqual(['Pedro', 'Marta', 'Ana', 'Luis']);
    expect(names(show('<pt-leaderboard data="agents" name="agent" value="sales" sort="none"></pt-leaderboard>', { agents }))).toEqual(['Ana', 'Luis', 'Marta', 'Pedro']);
  });

  it('shows each row’s change since the value it is compared with', () => {
    const el = show('<pt-leaderboard data="agents" name="agent" value="sales" compare="before" better="up"></pt-leaderboard>', { agents });
    expect(all(el, '.pt-leader-row').map((r) => r.querySelector('.pt-delta')?.getAttribute('aria-label') ?? null)).toEqual([
      'Down 16.7% vs previous period (120), worse',
      'Up 25.0% vs previous period (40), better',
      'Down 33.3% vs previous period (45), worse',
      null,
    ]);
  });

  it('tells how many places each row moved with rank-change', () => {
    // Before: Luis 120, Marta 45, Ana 40; Pedro was not there. Now: Luis, Ana, Marta, Pedro.
    const el = show('<pt-leaderboard data="agents" name="agent" value="sales" compare="before" rank-change better="up"></pt-leaderboard>', { agents });
    const moves = all(el, '.pt-leader-row').map((r) => r.querySelector('.pt-delta')!);
    expect(moves.map((m) => [m.className, m.getAttribute('aria-label')])).toEqual([
      ['pt-delta flat', 'Same place as before'],
      ['pt-delta good', 'Up 1 place'],
      ['pt-delta bad', 'Down 1 place'],
      ['pt-delta flat', null],
    ]);
    expect(text(moves[1])).toMatch(/^▲ 1 ✓$/);
    expect(text(moves[2])).toMatch(/^▼ 1 ⚠/);
    expect(text(moves[3])).toBe('New');
    // A list that starts with the worst reads a step up as bad news.
    const costs = show('<pt-leaderboard data="agents" name="agent" value="sales" compare="before" rank-change better="down"></pt-leaderboard>', { agents });
    expect(all(costs, '.pt-delta').map((m) => m.className)).toEqual(['pt-delta flat', 'pt-delta bad', 'pt-delta good', 'pt-delta flat']);
  });

  it('shows the first rows, and the rest when asked', () => {
    const el = show('<pt-leaderboard data="agents" name="agent" value="sales" limit="2"></pt-leaderboard>', { agents });
    expect(names(el)).toEqual(['Luis', 'Ana']);
    const more = el.querySelector<HTMLButtonElement>('.pt-leader-more button')!;
    expect([text(more), more.getAttribute('aria-expanded')]).toEqual(['Show all 4', 'false']);
    click(more);
    expect(names(el)).toEqual(['Luis', 'Ana', 'Marta', 'Pedro']);
    expect([text(more), more.getAttribute('aria-expanded')]).toEqual(['Show fewer', 'true']);
    click(more);
    expect(names(el)).toEqual(['Luis', 'Ana']);
    // Nothing to open when every row is shown.
    expect(show('<pt-leaderboard data="agents" name="agent" value="sales"></pt-leaderboard>', { agents }).querySelector('.pt-leader-more')).toBeNull();
  });

  it('makes each name a link that sets the page’s filters from its row', () => {
    const el = show('<pt-leaderboard data="agents" name="agent" value="sales" click-filters="person:agent, team:team" click-tab="person"></pt-leaderboard>', { agents });
    const links = all(el, '.pt-leader-name.pt-filter-link');
    expect(links).toHaveLength(4);
    click(links[1]);
    expect(sent('filter')).toEqual([{ type: 'filter', values: { person: 'Ana', team: 'North' }, tab: 'person' }]);
  });

  it('leaves the shares out when a value takes from the total, and draws its bar as a loss', () => {
    const signed = source({ item: 'String', margin: 'Int32' }, [['a', 40], ['b', -20]]);
    const el = show('<pt-leaderboard data="signed" name="item" value="margin" share></pt-leaderboard>', { signed });
    expect(el.querySelector('.pt-leader-share')).toBeNull();
    expect(all(el, '.pt-leader-track').map((t) => [t.classList.contains('neg'), t.querySelector<HTMLElement>('span')!.style.width])).toEqual([
      [false, '100%'],
      [true, '50%'],
    ]);
  });

  it('says when there is nothing to rank, and speaks the page’s language', () => {
    const none = source({ agent: 'String', sales: 'Int32' }, []);
    expect(part(show('<pt-leaderboard data="none" name="agent" value="sales"></pt-leaderboard>', { none }), '.pt-empty')).toBe('No data for this selection.');
    const el = show('<pt-leaderboard data="agents" name="agent" value="sales" limit="2"></pt-leaderboard>', { agents }, { locale: 'es-ES' });
    expect(part(el, '.pt-leader-more')).toBe('Ver todos (4)');
  });
});

describe('pt-breakdown', () => {
  const sales = source({ channel: 'String', revenue: 'Int32' }, [
    ['Web', 50],
    ['Store', 30],
    ['Web', 10],
    ['Phone', 10],
  ]);
  const parts = (el: Element) => all(el, '.pt-breakdown-part').map((p) => all(p, 'span').slice(1).map(text));

  it('adds up the rows of each part and gives each its share of the total', () => {
    const el = show('<pt-breakdown data="sales" group="channel" value="revenue" total-label="Revenue"></pt-breakdown>', { sales });
    expect(part(el, '.pt-breakdown-total')).toBe('100 Revenue');
    expect(parts(el)).toEqual([
      ['Web', '60', '60.0%'],
      ['Store', '30', '30.0%'],
      ['Phone', '10', '10.0%'],
    ]);
    const bar = el.querySelector('.pt-breakdown-bar')!;
    expect(bar.getAttribute('role')).toBe('img');
    expect(bar.getAttribute('aria-label')).toBe('Parts of a whole. 3 groups; the largest: Web 60.0%, Store 30.0%, Phone 10.0%.');
    expect(all(bar, 'span').map((s) => s.getAttribute('style')!.split(';')[0])).toEqual(['flex: 0.60000 1 0%', 'flex: 0.30000 1 0%', 'flex: 0.10000 1 0%']);
    expect(all(bar, 'span').map((s) => s.title)).toEqual(['Web: 60 · 60.0%', 'Store: 30 · 30.0%', 'Phone: 10 · 10.0%']);
  });

  it('keeps the largest parts and adds the rest up as Other, in grey', () => {
    const el = show('<pt-breakdown data="sales" group="channel" value="revenue" limit="2"></pt-breakdown>', { sales });
    expect(parts(el)).toEqual([
      ['Web', '60', '60.0%'],
      ['Other', '40', '40.0%'],
    ]);
    expect(all(el, '.pt-breakdown-key').map((k) => k.getAttribute('style')!.includes('var(--neutral)'))).toEqual([false, true]);
    expect(part(el, '.pt-breakdown-total')).toBe('100 Total');
  });

  it('keeps the order of the rows with sort="none"', () => {
    expect(parts(show('<pt-breakdown data="sales" group="channel" value="revenue" sort="none"></pt-breakdown>', { sales })).map((p) => p[0])).toEqual(['Web', 'Store', 'Phone']);
    const ratings = source({ stars: 'String', n: 'Int32' }, [['1', 5], ['2', 10], ['3', 85]]);
    expect(parts(show('<pt-breakdown data="ratings" group="stars" value="n" sort="none"></pt-breakdown>', { ratings })).map((p) => p[0])).toEqual(['1', '2', '3']);
  });

  it('draws a ring with the total in its middle', () => {
    const el = show('<pt-breakdown data="sales" group="channel" value="revenue" shape="donut" total-label="Revenue" title="By channel"></pt-breakdown>', { sales });
    expect(el.querySelector('.pt-breakdown')!.classList.contains('is-donut')).toBe(true);
    const arcs = all(el, '.pt-breakdown-ring circle');
    expect(arcs).toHaveLength(3);
    // Each arc as long as its share of the ring, less the sliver between two arcs; each starts where the last ended.
    const around = 2 * Math.PI * 50;
    expect(arcs.map((a) => Number(a.getAttribute('stroke-dasharray')!.split(' ')[0]))).toEqual([0.6, 0.3, 0.1].map((share) => Number((share * around - 1.5).toFixed(2))));
    expect(arcs.map((a) => Number(a.getAttribute('stroke-dashoffset')))).toEqual([0, 0.6, 0.9].map((share) => Number((-share * around).toFixed(2))));
    expect(part(el, '.pt-breakdown-center')).toBe('100 Revenue');
    expect(el.querySelector('.pt-breakdown-donut')!.getAttribute('aria-label')).toMatch(/^Parts of a whole: By channel\. 3 groups/);
  });

  it('draws a hundred squares, each 1 % of the total', () => {
    const thirds = source({ k: 'String', v: 'Int32' }, [['a', 1], ['b', 1], ['c', 1]]);
    const el = show('<pt-breakdown data="thirds" group="k" value="v" shape="waffle"></pt-breakdown>', { thirds });
    const cells = all(el, '.pt-breakdown-waffle > span');
    expect(cells).toHaveLength(100);
    // 33.3 % each: the square left over goes to the first.
    const by = new Map<string, number>();
    for (const c of cells) by.set(c.title.split(':')[0]!, (by.get(c.title.split(':')[0]!) ?? 0) + 1);
    expect([...by]).toEqual([['a', 34], ['b', 33], ['c', 33]]);
  });

  it('refuses a part below zero, and leaves out the parts that are nothing', () => {
    const signed = source({ channel: 'String', revenue: 'Int32' }, [['Web', 50], ['Returns', -5]]);
    expect(text(show('<pt-breakdown data="signed" group="channel" value="revenue"></pt-breakdown>', { signed }))).toBe(
      FAILED + 'Parts of a whole need values of zero or more; revenue has negative ones. Draw it as a bar chart instead.',
    );
    const zero = source({ channel: 'String', revenue: 'Int32' }, [['Web', 50], ['Fax', 0]]);
    expect(parts(show('<pt-breakdown data="zero" group="channel" value="revenue"></pt-breakdown>', { zero }))).toEqual([['Web', '50', '100.0%']]);
    const nothing = source({ channel: 'String', revenue: 'Int32' }, [['Web', 0]]);
    expect(part(show('<pt-breakdown data="nothing" group="channel" value="revenue"></pt-breakdown>', { nothing }), '.pt-empty')).toBe('No data for this selection.');
  });

  it('does not add up amounts in several currencies', () => {
    const mixed = source({ channel: 'String', revenue: 'Int32', currency: 'String' }, [['Web', 50, 'EUR'], ['Store', 30, 'USD']]);
    const el = show('<pt-breakdown data="mixed" group="channel" value="revenue" format="money:currency"></pt-breakdown>', { mixed });
    expect(el.querySelector('.pt-notice')).not.toBeNull();
    expect(el.querySelector('.pt-breakdown')).toBeNull();
  });
});

describe('pt-dumbbell', () => {
  const stores = source({ store: 'String', before: 'Nullable(Int32)', after: 'Nullable(Int32)' }, [
    ['North', 100, 150],
    ['South', 200, 100],
    ['East', 120, null],
  ]);
  const rows = (el: Element) => all(el, '.pt-dumbbell-row');

  it('places both values of every row on one scale, and writes them', () => {
    const el = show('<pt-dumbbell data="stores" name="store" from="before" to="after" from-label="2025" to-label="2026" better="up"></pt-dumbbell>', { stores });
    expect(part(el, '.pt-dumbbell-key')).toBe('2025 2026');
    expect(rows(el).map((r) => part(r, '.pt-dumbbell-name'))).toEqual(['North', 'South', 'East']);
    expect(rows(el).map((r) => part(r, '.pt-dumbbell-figures').replace(/︎/g, ''))).toEqual(['100 → 150 ▲ 50.0% ✓', '200 → 100 ▼ 50.0% ⚠', '120 → –']);
    // From 100 to 200: the dots at their share of the way, the line between them.
    expect(rows(el).map((r) => all(r, '.pt-dumbbell-track .pt-dumbbell-dot').map((d) => [d.classList.contains('is-to') ? 'to' : 'from', d.style.left]))).toEqual([
      [['from', '0%'], ['to', '50%']],
      [['from', '100%'], ['to', '0%']],
      [['from', '20%']],
    ]);
    expect(rows(el).map((r) => { const line = r.querySelector<HTMLElement>('.pt-dumbbell-line'); return line ? [line.style.left, line.style.width] : null; })).toEqual([['0%', '50%'], ['0%', '100%'], null]);
    expect(part(el, '.pt-dumbbell-axis')).toBe('100 200');
    expect(el.querySelector('.pt-dumbbell-axis')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('draws in grey the rows that got worse, and says both values to screen readers', () => {
    const el = show('<pt-dumbbell data="stores" name="store" from="before" to="after" from-label="2025" to-label="2026" better="up"></pt-dumbbell>', { stores });
    expect(rows(el).map((r) => r.classList.contains('is-worse'))).toEqual([false, true, false]);
    expect(rows(el)[1]!.querySelector('.pt-delta')!.getAttribute('aria-label')).toBe('Down 50.0% 2025 (200), worse');
    expect(rows(el)[0]!.querySelector('.pt-dumbbell-figures')!.textContent).toContain('2025 100 → , 2026 150');
    // Less is better: the same rows the other way round.
    const down = show('<pt-dumbbell data="stores" name="store" from="before" to="after" better="down"></pt-dumbbell>', { stores });
    expect(rows(down).map((r) => r.classList.contains('is-worse'))).toEqual([true, false, false]);
    expect(part(down, '.pt-dumbbell-key')).toBe('Before After');
  });

  it('orders the rows by their gain or by their second value, those without it last', () => {
    const names = (sort: string) => rows(show(`<pt-dumbbell data="stores" name="store" from="before" to="after" sort="${sort}"></pt-dumbbell>`, { stores })).map((r) => part(r, '.pt-dumbbell-name'));
    expect(names('change')).toEqual(['North', 'South', 'East']);
    expect(names('value')).toEqual(['North', 'South', 'East']);
    const more = source({ store: 'String', before: 'Int32', after: 'Int32' }, [['a', 10, 12], ['b', 10, 30], ['c', 50, 40]]);
    const order = (sort: string) => rows(show(`<pt-dumbbell data="more" name="store" from="before" to="after" sort="${sort}"></pt-dumbbell>`, { more })).map((r) => part(r, '.pt-dumbbell-name'));
    expect(order('change')).toEqual(['b', 'a', 'c']);
    expect(order('value')).toEqual(['c', 'b', 'a']);
  });

  it('shows the first rows and says how many there are', () => {
    const el = show('<pt-dumbbell data="stores" name="store" from="before" to="after" limit="2"></pt-dumbbell>', { stores });
    expect(rows(el)).toHaveLength(2);
    expect(part(el, '.pt-chart-note')).toBe('Showing 2 of 3.');
  });
});

describe('pt-waterfall', () => {
  const bridge = source({ step: 'String', amount: 'Int32' }, [
    ['Opening', 100],
    ['New', 50],
    ['Lost', -30],
  ]);
  const bars = (el: Element) =>
    all(el, '.pt-waterfall-row').map((r) => {
      const bar = r.querySelector<HTMLElement>('.pt-waterfall-bar')!;
      return [pct(bar.style.left), pct(bar.style.width), bar.className.replace('pt-waterfall-bar', '').trim()];
    });
  const figures = (el: Element) => all(el, '.pt-waterfall-row').map((r) => [part(r, '.pt-waterfall-name'), part(r, '.pt-waterfall-value')]);

  it('starts each step where the one before ended, and works out the closing total', () => {
    const el = show('<pt-waterfall data="bridge" x="step" value="amount" opening end-label="Closing"></pt-waterfall>', { bridge });
    expect(figures(el)).toEqual([
      ['Opening', '100'],
      ['New', '+50'],
      ['Lost', '-30'],
      ['Closing', '120'],
    ]);
    // On a scale from 0 to 150, the highest the running total gets.
    expect(bars(el)).toEqual([
      [0, 66.7, ''],
      [66.7, 33.3, 'is-good'],
      [80, 20, 'is-bad'],
      [0, 80, ''],
    ]);
    expect(all(el, '.pt-waterfall-row').map((r) => r.classList.contains('is-total'))).toEqual([true, false, false, true]);
    // Screen readers hear where each step leaves the total.
    expect(all(el, '.pt-waterfall-row').map((r) => r.textContent)).toEqual(['Opening 100', 'New +50, running total 150', 'Lost -30, running total 120', 'Closing 120']);
    // A line joins each step to the next; the last row has nothing after it.
    expect(all(el, '.pt-waterfall-link').map((l) => pct(l.style.left))).toEqual([66.7, 100, 80]);
  });

  it('reads every row as a change from zero without opening, and marks zero when the total goes under it', () => {
    const result = source({ line: 'String', amount: 'Int32' }, [['Revenue', 100], ['Costs', -130]]);
    const el = show('<pt-waterfall data="result" x="line" value="amount"></pt-waterfall>', { result });
    expect(figures(el)).toEqual([
      ['Revenue', '+100'],
      ['Costs', '-130'],
      ['Total', '-30'],
    ]);
    // From -30 to 100.
    expect(bars(el)).toEqual([
      [23.1, 76.9, 'is-good'],
      [0, 100, 'is-bad'],
      [0, 23.1, ''],
    ]);
    expect(all(el, '.pt-waterfall-zero').map((z) => pct(z.style.left))).toEqual([23.1, 23.1, 23.1]);
    expect(show('<pt-waterfall data="bridge" x="step" value="amount" opening></pt-waterfall>', { bridge }).querySelector('.pt-waterfall-zero')).toBeNull();
  });

  it('reads a step down as good news with better="down"', () => {
    const el = show('<pt-waterfall data="bridge" x="step" value="amount" opening better="down"></pt-waterfall>', { bridge });
    expect(bars(el).map((b) => b[2])).toEqual(['', 'is-bad', 'is-good', '']);
  });

  it('names its steps in the page’s words when they are dates, and its total in the page’s language', () => {
    const months = source({ month: 'Date', net: 'Int32' }, [['2026-10-01', 10], ['2026-11-01', -4]]);
    const el = show('<pt-waterfall data="months" x="month" value="net"></pt-waterfall>', { months }, { locale: 'es-ES' });
    expect(figures(el).map((f) => f[0])).toEqual(['oct 2026', 'nov 2026', 'Total']);
    expect(all(el, '.pt-waterfall-row')[0]!.textContent).toBe('oct 2026 +10, acumulado 10');
  });
});
