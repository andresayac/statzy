import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../web/frame/runtime';
import '../../../plugins/core/index.js';
import { charts, fakeEcharts, lastChart } from './fake-echarts';
import { click, draw, listen, page, send, sent, source, text } from './harness';

/*
 * The core plugin's components drawn as lists and rows rather than charts:
 * a ranking (pt-leaderboard), parts of a whole (pt-breakdown), two values per
 * row on one scale (pt-dumbbell) and a bridge between two totals (pt-waterfall).
 */

// The theme's colours, as the frame's style sheet gives them: cells are shaded from the accent.
const sheet = document.createElement('style');
sheet.textContent = ':root { --accent: #047857; --accent-soft: #e6f4ed; --surface: #ffffff; --bad: #b93d0a; --muted: #585e68; }';
document.head.appendChild(sheet);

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

  it('adds the steps past thirty into one, so the closing total counts every row', () => {
    const many = source({ step: 'String', amount: 'Int32' }, Array.from({ length: 35 }, (_, i) => [`Step ${i + 1}`, i + 1]));
    const el = show('<pt-waterfall data="many" x="step" value="amount"></pt-waterfall>', { many });
    const shown = figures(el);
    expect(shown).toHaveLength(31);
    expect(shown[28]).toEqual(['Step 29', '+29']);
    // Steps 30 to 35: 30 + 31 + 32 + 33 + 34 + 35.
    expect(shown[29]).toEqual(['Other changes (6)', '+195']);
    expect(shown[30]).toEqual(['Total', '630']);
    // Nothing is left out, so nothing says so.
    expect(el.querySelector('.pt-chart-note')).toBeNull();
  });

  it('names its steps in the page’s words when they are dates, and its total in the page’s language', () => {
    const months = source({ month: 'Date', net: 'Int32' }, [['2026-10-01', 10], ['2026-11-01', -4]]);
    const el = show('<pt-waterfall data="months" x="month" value="net"></pt-waterfall>', { months }, { locale: 'es-ES' });
    expect(figures(el).map((f) => f[0])).toEqual(['oct 2026', 'nov 2026', 'Total']);
    expect(all(el, '.pt-waterfall-row')[0]!.textContent).toBe('oct 2026 +10, acumulado 10');
  });
});

describe('pt-feed', () => {
  const events = source({ what: 'String', at: 'DateTime', who: 'String', status: 'String', amount: 'Float64', note: 'Nullable(String)' }, [
    ['Order 2', '2026-12-02 09:30:00', 'Ana', 'Paid', 20, null],
    ['Order 3', '2026-12-03 16:05:00', 'Luis', 'Late', 30, 'Waiting for stock'],
    ['Order 1', '2026-12-02 08:00:00', 'Ana', 'Failed', 10, null],
    ['Order 4', null, 'Marta', 'Odd', 40, null],
  ]);
  const html = (more = '') => `<pt-feed data="events" text="what" time="at" who="who" status="status" tones="Paid:good, Late:warn, Failed:bad" value="amount" ${more}></pt-feed>`;
  const items = (el: Element) => all(el, '.pt-feed-item').map((i) => part(i, '.pt-feed-text'));

  it('lists the newest first, grouped under a heading for each day, those without a time last', () => {
    const el = show(html(), { events });
    expect(all(el, '.pt-feed-day').map(text)).toEqual(['Thu, Dec 3', 'Wed, Dec 2', '–']);
    expect(all(el, '.pt-feed-day').map((d) => [d.getAttribute('role'), d.getAttribute('aria-level')])).toEqual([
      ['heading', '4'],
      ['heading', '4'],
      ['heading', '4'],
    ]);
    expect(items(el)).toEqual(['Order 3', 'Order 2', 'Order 1', 'Order 4']);
    // Each day is a list of its own.
    expect(all(el, '.pt-feed-list').map((l) => l.children.length)).toEqual([1, 2, 1]);
  });

  it('writes the hour, who, the status as a tag in its tone, the detail and the amount', () => {
    const el = show(html('detail="note" format="int"'), { events });
    const first = el.querySelector('.pt-feed-item')!;
    expect(text(first)).toBe('Order 3 30 Waiting for stock 04:05 PM Luis Late');
    expect(first.className).toBe('pt-feed-item is-warn');
    expect(all(el, '.pt-feed-meta .chip').map((c) => c.className)).toEqual(['chip warn', 'chip good', 'chip bad', 'chip pt-plain']);
    expect(el.querySelectorAll('.pt-feed-detail')).toHaveLength(1);
  });

  it('puts the oldest first with sort="asc", and keeps the rows’ order with none', () => {
    expect(items(show(html('sort="asc"'), { events }))).toEqual(['Order 1', 'Order 2', 'Order 3', 'Order 4']);
    expect(items(show(html('sort="none"'), { events }))).toEqual(['Order 2', 'Order 3', 'Order 1', 'Order 4']);
  });

  it('shows the first events and says how many there are', () => {
    const el = show(html('limit="2"'), { events });
    expect(items(el)).toEqual(['Order 3', 'Order 2']);
    expect(part(el, '.pt-chart-note')).toBe('Showing 2 of 4.');
  });

  it('shows a time that is not a date as it comes, without days', () => {
    const tickets = source({ what: 'String', when: 'String' }, [['Printer jammed', '2 h ago'], ['New laptop', 'yesterday']]);
    const el = show('<pt-feed data="tickets" text="what" time="when"></pt-feed>', { tickets });
    expect(el.querySelector('.pt-feed-day')).toBeNull();
    expect(all(el, '.pt-feed-meta').map(text)).toEqual(['2 h ago', 'yesterday']);
  });

  it('says what is wrong with a tone', () => {
    expect(text(show(html().replace('Failed:bad', 'Failed:red'), { events }))).toContain('tones: "Failed:red" is not valid');
  });

  it('writes days in the page’s language, and with their year when the list covers two', () => {
    const turn = source({ what: 'String', at: 'Date' }, [['New year', '2027-01-01'], ['Last one', '2026-12-31']]);
    expect(all(show('<pt-feed data="turn" text="what" time="at"></pt-feed>', { turn }, { locale: 'es-ES' }), '.pt-feed-day').map(text)).toEqual(['vie, 1 ene 2027', 'jue, 31 dic 2026']);
  });
});

describe('pt-status', () => {
  // Three days for two services; "Mail" has no row on the second day.
  const days = source({ service: 'String', day: 'Date', status: 'String' }, [
    ['Web', '2026-12-01', 'Up'],
    ['Web', '2026-12-02', 'Down'],
    ['Web', '2026-12-03', 'Up'],
    ['Mail', '2026-12-01', 'Up'],
    ['Mail', '2026-12-03', 'Slow'],
  ]);
  const html = '<pt-status data="days" name="service" date="day" status="status" tones="Up:good, Slow:warn, Down:bad" days="7"></pt-status>';
  const rows = (el: Element) => all(el, '.pt-status-row');
  const cells = (r: Element) => all(r, '.pt-status-strip > i').map((i) => i.className);

  it('shows each item’s status now, a strip of its days and the share of good ones', () => {
    const el = show(html, { days });
    expect(rows(el).map((r) => [part(r, '.pt-status-name'), part(r, '.chip'), r.querySelector('.chip')!.className, part(r, '.pt-status-share')])).toEqual([
      ['Web', 'Up', 'chip good', '66.7%'],
      ['Mail', 'Slow', 'chip warn', '50.0%'],
    ]);
    // Seven days up to the latest in the data: four before the first row, with nothing.
    expect(cells(rows(el)[0]!)).toEqual(['is-none', 'is-none', 'is-none', 'is-none', 'is-good', 'is-bad', 'is-good']);
    expect(cells(rows(el)[1]!)).toEqual(['is-none', 'is-none', 'is-none', 'is-none', 'is-good', 'is-none', 'is-warn']);
    expect(all(rows(el)[1]!, '.pt-status-strip > i').slice(-2).map((i) => i.title)).toEqual(['Dec 2: No data', 'Dec 3: Slow']);
  });

  it('says the strip in words, what the share counts and what each colour is', () => {
    const el = show(html, { days });
    const strip = rows(el)[0]!.querySelector('.pt-status-strip')!;
    expect(strip.getAttribute('role')).toBe('img');
    expect(strip.getAttribute('aria-label')).toBe('7 days, Nov 27 to Dec 3: 2 Up, 1 Down');
    expect(rows(el)[0]!.querySelector('.pt-status-share')!.textContent).toBe('66.7% Share of days: Up');
    // In the order the page gives its tones.
    expect(all(el, '.pt-status-key > span').map(text)).toEqual(['Up', 'Slow', 'Down']);
  });

  it('keeps the last row of a day, and leaves out the share without good statuses', () => {
    const twice = source({ service: 'String', day: 'Date', status: 'String' }, [
      ['Web', '2026-12-01', 'Down'],
      ['Web', '2026-12-01', 'Up'],
    ]);
    const el = show('<pt-status data="twice" name="service" date="day" status="status" tones="Down:bad" days="7"></pt-status>', { twice });
    expect(part(el, '.chip')).toBe('Up');
    expect(el.querySelector('.chip')!.className).toBe('chip pt-plain');
    expect(el.querySelector('.pt-status-share')).toBeNull();
  });
});

describe('pt-cohort', () => {
  const cohorts = source({ cohort: 'Date', month: 'UInt8', customers: 'Int32' }, [
    ['2026-09-01', 0, 100],
    ['2026-09-01', 1, 60],
    ['2026-09-01', 2, 40],
    ['2026-10-01', 0, 300],
    ['2026-10-01', 1, 150],
  ]);
  const grid = (el: Element) => all(el, 'tr').map((tr) => Array.from(tr.children).map(text));

  it('writes each cell as a share of its cohort, with the size and a weighted average', () => {
    const el = show('<pt-cohort data="cohorts" cohort="cohort" period="month" value="customers" cohort-label="Signed up" period-label="Month"></pt-cohort>', { cohorts });
    expect(grid(el)).toEqual([
      ['Signed up', 'Size', 'Month 0', 'Month 1', 'Month 2'],
      ['Sep 2026', '100', '100.0%', '60.0%', '40.0%'],
      ['Oct 2026', '300', '100.0%', '50.0%', ''],
      // Month 1: (60 + 150) / (100 + 300); month 2 only from the cohort that reached it.
      ['Average', '', '100.0%', '52.5%', '40.0%'],
    ]);
    // The first period is all of each cohort: written, not shaded; the others shaded by their share.
    const shaded = all(el, 'tbody td').map((td) => Boolean(td.style.backgroundColor));
    expect(shaded).toEqual([false, false, true, true, false, false, true, false]);
    expect(all(el, 'tbody .pt-cohort-start')).toHaveLength(2);
  });

  it('writes the values as they are with show="value"', () => {
    const el = show('<pt-cohort data="cohorts" cohort="cohort" period="month" value="customers" show="value" average="false"></pt-cohort>', { cohorts });
    expect(grid(el)).toEqual([
      ['cohort', '0', '1', '2'],
      ['Sep 2026', '100', '60', '40'],
      ['Oct 2026', '300', '150', ''],
    ]);
    expect(el.querySelector('tfoot')).toBeNull();
  });

  it('counts a cohort from its first period with data', () => {
    const late = source({ cohort: 'String', period: 'UInt8', n: 'Int32' }, [['B', 1, 50], ['B', 2, 25], ['A', 0, 10]]);
    const el = show('<pt-cohort data="late" cohort="cohort" period="period" value="n" average="false"></pt-cohort>', { late });
    expect(grid(el).slice(1)).toEqual([
      ['B', '50', '', '100.0%', '50.0%'],
      ['A', '10', '100.0%', '', ''],
    ]);
  });
});

describe('pt-boxplot', () => {
  const times = source({ carrier: 'String', days: 'Float64' }, [
    ...[1, 2, 3, 4, 5].map((d) => ['Fast', d]),
    ...[2, 4, 6, 8, 30].map((d) => ['Slow', d]),
  ]);
  const html = (more = '') => `<pt-boxplot data="times" group="carrier" value="days" ${more}></pt-boxplot>`;
  const rows = (el: Element) => all(el, '.pt-box-row');
  const place = (r: Element, selector: string) => all(r, selector).map((p) => [pct(p.style.left), p.style.width ? pct(p.style.width) : null]);
  /** Where a value sits on a scale from 1 to 30, in percent. */
  const at = (v: number) => pct(String(((v - 1) / 29) * 100));
  const span = (n: number) => pct(String((n / 29) * 100));

  it('draws each group’s middle half, its median, its whiskers and the values far from the rest', () => {
    const el = show(html(), { times });
    expect(rows(el).map((r) => [part(r, '.pt-box-name'), part(r, '.pt-box-value'), part(r, '.pt-box-count')])).toEqual([
      ['Fast', '3', 'median · 5 rows'],
      ['Slow', '6', 'median · 5 rows'],
    ]);
    // Slow: the box from 4 to 8, whiskers to 2 and 8 (30 is past 8 + 1.5 × 4), and 30 a dot.
    expect(place(rows(el)[1]!, '.pt-box-box')).toEqual([[at(4), span(4)]]);
    expect(place(rows(el)[1]!, '.pt-box-median')).toEqual([[at(6), null]]);
    expect(place(rows(el)[1]!, '.pt-box-whisker')).toEqual([[at(2), span(6)]]);
    expect(place(rows(el)[1]!, '.pt-box-far')).toEqual([[100, null]]);
    expect(rows(el)[0]!.querySelectorAll('.pt-box-far')).toHaveLength(0);
    expect(part(el, '.pt-box-axis')).toBe('1 30');
  });

  it('says where the values go in words, and how to read it', () => {
    const el = show(html('format="dec1"'), { times });
    expect(rows(el)[1]!.title).toBe('from 2.0 to 30.0; half of them between 4.0 and 8.0; 1 value far from the rest');
    expect(rows(el)[1]!.querySelector('.pt-sr-only')!.textContent).toBe(', ' + rows(el)[1]!.title);
    expect(part(el, '.pt-chart-note')).toMatch(/^Each box holds the middle half/);
  });

  it('puts the highest median first, and draws one box without a group', () => {
    expect(rows(show(html('sort="median"'), { times })).map((r) => part(r, '.pt-box-name'))).toEqual(['Slow', 'Fast']);
    const one = show('<pt-boxplot data="times" value="days"></pt-boxplot>', { times });
    expect(one.querySelector('.pt-box')!.classList.contains('is-single')).toBe(true);
    expect(rows(one)).toHaveLength(1);
    expect(one.querySelector('.pt-box-name')).toBeNull();
    expect(part(one, '.pt-box-value')).toBe('4');
  });
});

describe('pt-pace', () => {
  // Ten days of April at 100 a day: 1,000 so far, 100 a day, 20 days to go.
  const april = source(
    { day: 'Date', revenue: 'Int32' },
    Array.from({ length: 10 }, (_, i) => [`2026-04-${String(i + 1).padStart(2, '0')}`, 100]),
  );
  const html = (more: string) => `<pt-pace data="april" x="day" value="revenue" ${more}></pt-pace>`;
  const figures = (el: Element) => all(el, '.pt-pace-figure').map(text);
  const says = (el: Element) => text(el.querySelector('.pt-pace-says')).replace(/︎/g, '');

  it('says where the period is heading at the pace of the days gone, and what it needs a day', () => {
    const el = show(html('target="3600"'), { april });
    expect(figures(el)).toEqual(['So far 1,000 through Apr 10', 'At this pace 3,000 by Apr 30', 'Target 3,600']);
    expect(el.querySelector('.pt-pace-value.bad')).not.toBeNull();
    expect(says(el)).toBe('⚠ At this pace it ends 600 short of the target. From now on it needs 130 a day.');
    const ahead = show(html('target="2500"'), { april });
    expect(says(ahead)).toBe('✓ At this pace it reaches the target on Apr 25. From now on it needs 75 a day.');
    expect(says(show(html('target="800"'), { april }))).toBe('✓ Target reached on Apr 8.');
  });

  it('draws the running total, its projection, an even pace and the target', () => {
    show(html('target="3600"'), { april });
    const o = lastChart().option;
    expect(o.series.map((s: { name: string }) => s.name)).toEqual(['Even pace', 'At this pace', 'So far']);
    const [even, ahead, soFar] = o.series as { data: (number | null)[] }[];
    expect(o.xAxis.data).toHaveLength(30);
    expect(soFar!.data.slice(0, 10)).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
    expect(soFar!.data.slice(10).every((v) => v === null)).toBe(true);
    // The projection starts at the last day with data.
    expect(ahead!.data.slice(8, 11)).toEqual([null, 1000, 1100]);
    expect(ahead!.data.at(-1)).toBe(3000);
    expect(even!.data[0]).toBe(120);
    expect(even!.data.at(-1)).toBe(3600);
    expect(o.series[2].markLine.data).toEqual([{ yAxis: 3600 }]);
    expect(o.series[2].markLine.label.formatter).toBe('Target 3,600');
    // The axis reaches the target, which the data stays under.
    expect(o.yAxis.max).toBe(4000);
    expect(lastChart().getDom().getAttribute('aria-label')).toMatch(/At this pace it ends 600 short of the target\. From now on it needs 130 a day\.$/);
  });

  it('reads a limit with better="down"', () => {
    const over = show(html('target="2500" better="down" target-label="Budget"'), { april });
    expect(figures(over)[2]).toBe('Budget 2,500');
    expect(says(over)).toBe('⚠ At this pace it goes over on Apr 25, ending 500 over. 75 a day left to stay within it.');
    expect(says(show(html('target="4000" better="down"'), { april }))).toBe('✓ At this pace it ends 1,000 under. 150 a day left to stay within it.');
    expect(says(show(html('target="900" better="down"'), { april }))).toBe('⚠ Over the limit since Apr 9.');
  });

  it('takes its period from start and end, and leaves out the days outside it', () => {
    const el = show(html('target="3600" start="2026-04-01" end="2026-04-20"'), { april });
    expect(figures(el)[1]).toBe('At this pace 2,000 by Apr 20');
    const before = source({ day: 'Date', revenue: 'Int32' }, [['2026-03-31', 500], ...april.rows]);
    const month = show('<pt-pace data="before" x="day" value="revenue" target="3600"></pt-pace>', { before });
    expect(figures(month)[0]).toBe('So far 1,000 through Apr 10');
    expect(part(month, '.pt-chart-note')).toBe('Days outside Apr 1 – Apr 30 are left out: 1.');
  });

  it('needs a target, and reads it from a column with goal', () => {
    expect(text(show(html(''), { april }))).toContain(FAILED);
    const withGoal = source({ day: 'Date', revenue: 'Int32', goal: 'Int32' }, april.rows.map((r) => [...r, 2500]));
    expect(says(show('<pt-pace data="withGoal" x="day" value="revenue" goal="goal"></pt-pace>', { withGoal }))).toMatch(/reaches the target on Apr 25/);
  });
});

describe('pt-board', () => {
  const deals = source({ deal: 'String', stage: 'String', amount: 'Int32', owner: 'String', age: 'Int32', state: 'String' }, [
    ['A', 'Proposal', 10, 'Ana', 3, 'Hot'],
    ['B', 'New', 5, 'Luis', 20, 'Cold'],
    ['C', 'Proposal', 30, 'Ana', 15, 'Hot'],
    ['D', 'Lost', 7, 'Marta', 1, 'Cold'],
  ]);
  const html = (more = '') =>
    `<pt-board data="deals" stage="stage" name="deal" value="amount" who="owner" age="age" stuck="14" status="state" tones="Hot:good" stages="New, Proposal, Won" ${more}></pt-board>`;
  const columns = (el: Element) => all(el, '.pt-board-col').map((c) => [part(c, '.pt-board-head'), all(c, '.pt-board-name').map(text)]);

  it('puts the cards in the columns the page names, in its order and even empty, then the others', () => {
    const el = show(html(), { deals });
    expect(columns(el)).toEqual([
      ['New 1 5', ['B']],
      ['Proposal 2 40', ['A', 'C']],
      ['Won 0 0', []],
      ['Lost 1 7', ['D']],
    ]);
    expect(all(el, '.pt-board-count').map((c) => c.getAttribute('aria-label'))).toEqual(['1 item', '2 items', '0 items', '1 item']);
    expect(el.querySelector<HTMLElement>('.pt-board')!.style.getPropertyValue('--pt-board-cols')).toBe('4');
    expect(part(el.querySelectorAll('.pt-board-col')[2]!, '.pt-board-none')).toBe('–');
  });

  it('shows on each card its amount, who has it, its status and how long it has waited, marked past stuck', () => {
    const el = show(html(), { deals });
    const cards = all(el, '.pt-board-card');
    expect(cards.map((c) => text(c).replace(/︎/g, ''))).toEqual(['B 5 Luis Cold 20 days', 'A 10 Ana Hot 3 days', 'C 30 Ana Hot 15 days', 'D 7 Marta Cold 1 day']);
    expect(cards.map((c) => c.classList.contains('is-stuck'))).toEqual([true, false, true, false]);
    expect(all(el, '.pt-board-meta .chip').map((c) => c.className)).toEqual(['chip pt-plain', 'chip warn', 'chip good', 'chip good', 'chip warn', 'chip pt-plain']);
  });

  it('orders the cards by amount or by age, and says how many more a column has', () => {
    expect(columns(show(html('sort="value"'), { deals }))[1]![1]).toEqual(['C', 'A']);
    expect(columns(show(html('sort="age"'), { deals }))[1]![1]).toEqual(['C', 'A']);
    const el = show(html('limit="1"'), { deals });
    expect(columns(el)[1]![1]).toEqual(['A']);
    expect(part(el.querySelectorAll('.pt-board-col')[1]!, '.pt-board-more')).toBe('+1 more');
  });

  it('makes a card’s name a link that sets the page’s filters', () => {
    const el = show(html('click-filters="deal:deal" click-tab="deal"'), { deals });
    click(el.querySelectorAll('.pt-board-name')[2]);
    expect(sent('filter')).toEqual([{ type: 'filter', values: { deal: 'C' }, tab: 'deal' }]);
  });
});

describe('a line across a chart, dashed lines, lines on a scatter and rings', () => {
  const sales = source({ k: 'String', v: 'Int32', w: 'Int32' }, [['a', 20, 10], ['b', 40, 15]]);

  it('draws a target across bars, and the value axis reaches it', () => {
    const el = show('<pt-bar-chart data="sales" x="k" y="v" target="50" target-label="Goal"></pt-bar-chart>', { sales });
    let o = lastChart().option;
    expect(o.series[0].markLine.data).toEqual([{ yAxis: 50 }]);
    expect(o.series[0].markLine.label.formatter).toBe('Goal 50');
    expect(o.yAxis.max).toBe(60);
    expect(lastChart().getDom().getAttribute('aria-label')).toMatch(/A line at Goal: 50\.$/);
    expect(el.querySelector('.pt-error')).toBeNull();
    // Across horizontal bars; and stacked, against the height of each stack.
    show('<pt-bar-chart data="sales" x="k" y="v" orientation="horizontal" target="30"></pt-bar-chart>', { sales });
    o = lastChart().option;
    expect([o.series[0].markLine.data, o.xAxis.max, o.series[0].markLine.label.formatter]).toEqual([[{ xAxis: 30 }], undefined, 'Target 30']);
    show('<pt-bar-chart data="sales" x="k" y="v, w" stacked target="50"></pt-bar-chart>', { sales });
    expect(lastChart().option.yAxis.max).toBeUndefined();
    // Never over shares of 100 %.
    show('<pt-bar-chart data="sales" x="k" y="v, w" percent target="50"></pt-bar-chart>', { sales });
    expect(lastChart().option.series[0].markLine).toBeUndefined();
  });

  it('draws a line chart’s dashed columns dashed, in grey against one line in the accent', () => {
    show('<pt-line-chart data="sales" x="k" y="v, w" dashed="w" area target="45"></pt-line-chart>', { sales });
    const [now, before] = lastChart().option.series;
    expect([now.color, now.lineStyle.type, Boolean(now.areaStyle)]).toEqual(['#047857', undefined, true]);
    expect([before.color, before.lineStyle.type, before.areaStyle]).toEqual(['#585e68', 'dashed', undefined]);
    expect(now.markLine.data).toEqual([{ yAxis: 45 }]);
    expect(lastChart().option.yAxis.max).toBe(50);
    // Without dashed lines, the palette as before.
    show('<pt-line-chart data="sales" x="k" y="v, w"></pt-line-chart>', { sales });
    expect(lastChart().option.series.map((s: { color?: string }) => s.color)).toEqual([undefined, undefined]);
  });

  it('draws lines across a scatter at a value, the median or the mean', () => {
    const points = source({ x: 'Int32', y: 'Int32' }, [[1, 10], [2, 20], [3, 30], [4, 40]]);
    show('<pt-scatter data="points" x="x" y="y" x-line="median" y-line="25"></pt-scatter>', { points });
    expect(lastChart().option.series[0].markLine.data).toEqual([
      { xAxis: 2.5, label: { formatter: 'median 2.5', position: 'end' } },
      { yAxis: 25, label: { formatter: '25', position: 'insideEndTop' } },
    ]);
    expect(lastChart().getDom().getAttribute('aria-label')).toMatch(/; a line at x median 2\.5; a line at y 25\.$/);
    show('<pt-scatter data="points" x="x" y="y" y-line="mean"></pt-scatter>', { points });
    expect(lastChart().option.series[0].markLine.data).toEqual([{ yAxis: 25, label: { formatter: 'mean 25', position: 'insideEndTop' } }]);
    expect(text(show('<pt-scatter data="points" x="x" y="y" x-line="middle"></pt-scatter>', { points }))).toContain('x-line: "middle" is not valid. Write a number, median or mean.');
  });

  it('draws progress as rings, the share in the middle', () => {
    const budget = source({ k: 'String', spend: 'Int32', budget: 'Int32' }, [['a', 50, 100], ['b', 150, 100]]);
    const el = show('<pt-progress data="budget" by="k" value="spend" goal="budget" better="down" shape="ring"></pt-progress>', { budget });
    expect(el.querySelector('.pt-progress-list')!.className).toBe('pt-progress-list is-rings');
    const rings = all(el, '.pt-progress-ring');
    expect(rings.map((r) => [r.getAttribute('role'), r.getAttribute('aria-valuenow'), part(r, '.pt-progress-ring-share')])).toEqual([
      ['progressbar', '50', '50.0%'],
      ['progressbar', '100', '150.0%'],
    ]);
    const around = 2 * Math.PI * 34;
    expect(rings.map((r) => Number(r.querySelector('.pt-progress-ring-fill')!.getAttribute('stroke-dasharray')!.split(' ')[0]))).toEqual([Number((around / 2).toFixed(2)), Number(around.toFixed(2))]);
    expect(rings[1]!.querySelector('.pt-progress-ring-fill')!.getAttribute('class')).toBe('pt-progress-ring-fill bad');
    // The ring comes before the name; bars stay as they were without shape.
    expect(el.querySelector('.pt-progress-item')!.firstElementChild!.className).toBe('pt-progress-ring');
    expect(show('<pt-progress data="budget" by="k" value="spend" goal="budget"></pt-progress>', { budget }).querySelector('.pt-progress-ring')).toBeNull();
  });
});

describe('pt-metric-list', () => {
  const long = source({ metric: 'String', day: 'Date', value: 'Float64', before: 'Float64' }, [
    ['Revenue', '2026-11-02', 120, 90],
    ['Revenue', '2026-11-01', 100, 100],
    ['Refunds', '2026-11-01', 4, 2],
    ['Refunds', '2026-11-02', 6, 3],
    ['Visits', '2026-11-01', 50, 40],
  ]);
  const lines = (el: Element) => all(el, '.pt-metric').map((m) => [part(m, '.pt-metric-name'), part(m, '.pt-metric-value'), part(m, '.pt-delta').replace(/︎/g, '')]);

  it('gives each metric its last value, a trend line and its change since its first point', () => {
    const el = show('<pt-metric-list data="long" metric="metric" x="day" value="value" formats="Revenue:money0" better="Revenue:up, Refunds:down"></pt-metric-list>', { long });
    expect(lines(el)).toEqual([
      ['Revenue', '$120', '▲ 20.0% ✓'],
      ['Refunds', '6', '▲ 50.0% ⚠'],
      ['Visits', '50', ''],
    ]);
    // Two points draw a line; one point does not.
    expect(all(el, '.pt-metric-spark svg').map((s) => s.getAttribute('aria-label'))).toEqual(['Revenue: 2 points, from $100 to $120', 'Refunds: 2 points, from 4 to 6']);
    expect(el.querySelectorAll('.pt-metric')[0]!.querySelector('.pt-delta')!.getAttribute('aria-label')).toBe('Up 20.0% since Nov 1 ($100), better');
  });

  it('compares with a previous column, adds up without x, and keeps the metrics the page names in its order', () => {
    const against = show('<pt-metric-list data="long" metric="metric" x="day" value="value" previous="before" metrics="Visits, Revenue"></pt-metric-list>', { long });
    expect(lines(against)).toEqual([
      ['Visits', '50', '▲ 25.0%'],
      ['Revenue', '120', '▲ 33.3%'],
    ]);
    const sums = show('<pt-metric-list data="long" metric="metric" value="value"></pt-metric-list>', { long });
    expect(lines(sums).map((l) => l.slice(0, 2))).toEqual([
      ['Revenue', '220'],
      ['Refunds', '10'],
      ['Visits', '50'],
    ]);
    expect(sums.querySelector('.pt-metric-spark svg')).toBeNull();
  });

  it('says what is wrong with a format or a better', () => {
    expect(text(show('<pt-metric-list data="long" metric="metric" value="value" formats="Revenue:dollars"></pt-metric-list>', { long }))).toContain('formats: "dollars" is not a format.');
    expect(text(show('<pt-metric-list data="long" metric="metric" value="value" better="Revenue:higher"></pt-metric-list>', { long }))).toContain('better: "Revenue:higher" is not valid');
  });
});

describe('pt-diverging', () => {
  const change = source({ region: 'String', delta: 'Int32' }, [
    ['North', 40],
    ['South', -20],
    ['East', 10],
    ['West', -5],
    ['Centre', 0],
  ]);
  const rows = (el: Element) =>
    all(el, '.pt-diverging-row').map((r) => {
      const bar = r.querySelector<HTMLElement>('.pt-diverging-track > i')!;
      return [part(r, '.pt-diverging-name'), part(r, '.pt-diverging-value'), bar.className, pct(bar.style.left), pct(bar.style.width)];
    });

  it('draws each change from a middle line, the largest gain first, with the net and a sentence', () => {
    const el = show('<pt-diverging data="change" name="region" value="delta"></pt-diverging>', { change });
    expect(part(el, '.pt-diverging-head')).toBe('+25 Net change Biggest gain: North (+40). Biggest drop: South (-20).');
    expect(rows(el)).toEqual([
      ['North', '+40', 'is-good', 50, 50],
      ['East', '+10', 'is-good', 50, 12.5],
      ['Centre', '0', '', 50, 0],
      ['West', '-5', 'is-bad', 43.8, 6.3],
      ['South', '-20', 'is-bad', 25, 25],
    ]);
  });

  it('reads a fall as good news with better="down", and keeps the largest changes either way', () => {
    const down = show('<pt-diverging data="change" name="region" value="delta" better="down" net="false"></pt-diverging>', { change });
    expect(rows(down).map((r) => r[2])).toEqual(['is-bad', 'is-bad', '', 'is-good', 'is-good']);
    expect(down.querySelector('.pt-diverging-net')).toBeNull();
    const two = show('<pt-diverging data="change" name="region" value="delta" limit="2"></pt-diverging>', { change });
    expect(rows(two).map((r) => r[0])).toEqual(['North', 'South']);
    expect(part(two, '.pt-chart-note')).toBe('Showing 2 of 5.');
    // The net is of every row, not only those shown.
    expect(part(two, '.pt-diverging-net')).toBe('+25');
  });
});

describe('pt-line-chart with a forecast', () => {
  // 10, 20, 30, 40 by month: a straight line, so the forecast goes on 50, 60 with no spread.
  const months = source({ month: 'Date', sales: 'Int32' }, [
    ['2026-07-01', 10],
    ['2026-08-01', 20],
    ['2026-09-01', 30],
    ['2026-10-01', 40],
  ]);

  it('carries the line on by a straight line through it, with months after its last', () => {
    const el = show('<pt-line-chart data="months" x="month" y="sales" forecast="2"></pt-line-chart>', { months });
    const o = lastChart().option;
    expect(o.xAxis.data).toEqual(['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']);
    const [actual, forecast, low, band] = o.series as { name: string; data: (number | null)[]; stack?: string }[];
    expect(actual!.data).toEqual([10, 20, 30, 40, null, null]);
    expect(forecast!.name).toBe('Forecast');
    expect(forecast!.data.map((v) => (v === null ? null : Math.round(v)))).toEqual([null, null, null, 40, 50, 60]);
    // No spread around a straight line: the band has no width.
    expect(low!.stack).toBe('band');
    expect(band!.data.map((v) => (v === null ? null : Math.round(v)))).toEqual([null, null, null, 0, 0, 0]);
    expect(part(el, '.pt-chart-note')).toBe('Forecast: a straight line through the 4 points; the band is where 8 values in 10 would fall.');
    // The tooltip gives the forecast with its range.
    expect(o.tooltip.formatter([{ dataIndex: 5 }])).toBe('Dec 2026<br>Forecast: 60 (60 – 60)');
    expect(o.tooltip.formatter([{ dataIndex: 3 }])).toBe('Oct 2026<br>sales: 40');
  });

  it('widens its band the further it goes, and leaves charts of several lines alone', () => {
    const bumpy = source({ day: 'Date', n: 'Int32' }, [['2026-11-01', 10], ['2026-11-02', 14], ['2026-11-03', 9], ['2026-11-04', 15], ['2026-11-05', 12]]);
    show('<pt-line-chart data="bumpy" x="day" y="n" forecast="3"></pt-line-chart>', { bumpy });
    const o = lastChart().option;
    expect(o.xAxis.data.slice(5)).toEqual(['2026-11-06', '2026-11-07', '2026-11-08']);
    const widths = (o.series[3].data as (number | null)[]).slice(5) as number[];
    expect(widths[0]! > 0 && widths[1]! > widths[0]! && widths[2]! > widths[1]!).toBe(true);
    const two = source({ k: 'String', a: 'Int32', b: 'Int32' }, [['x', 1, 2], ['y', 2, 3], ['z', 3, 4]]);
    show('<pt-line-chart data="two" x="k" y="a, b" forecast="3"></pt-line-chart>', { two });
    expect(lastChart().option.series).toHaveLength(2);
  });
});

describe('pt-abtest', () => {
  // Control 10 %, B 15 %, C 9.5 %, a thousand visitors each.
  const test = source({ variant: 'String', visitors: 'UInt32', signups: 'UInt32' }, [
    ['A', 1000, 100],
    ['B', 1000, 150],
    ['C', 1000, 95],
  ]);
  const html = (more = '') => `<pt-abtest data="test" variant="variant" visitors="visitors" conversions="signups" ${more}></pt-abtest>`;
  const rows = (el: Element) =>
    all(el, '.pt-abtest-row').map((r) => [part(r, '.pt-abtest-name'), part(r, '.pt-abtest-figures'), part(r, '.pt-abtest-lift')]);
  const says = (el: Element) => all(el, '.pt-abtest-says p').map((p) => [p.className, text(p).replace(/︎/g, '')]);

  it('gives each variant its rate, and its lift on the control with a 95 % interval', () => {
    const el = show(html(), { test });
    // B: 0.05 ± 1.96 × √(0.1 × 0.9 / 1000 + 0.15 × 0.85 / 1000), as a share of the control's 10 %.
    expect(rows(el)).toEqual([
      ['A Control', '10.0% 100 of 1,000', '–'],
      ['B', '15.0% 150 of 1,000', '+50.0% +21.1% to +78.9%'],
      ['C', '9.5% 95 of 1,000', '-5.0% -31.0% to +21.0%'],
    ]);
    expect(says(el)[0]).toEqual(['good', '✓ B does better than A: +50.0% (+21.1% to +78.9%, 95 % interval). p < 0.001']);
    expect(says(el)[1]![0]).toBe('');
    expect(says(el)[1]![1]).toMatch(/^– No clear difference between C and A yet: the 95 % interval \(-31\.0% to \+21\.0%\) takes in no change\. p = 0\.70\d$/);
  });

  it('draws each interval around a middle line, on one scale', () => {
    const el = show(html(), { test });
    const marks = all(el, '.pt-abtest-row').map((r) => {
      const bar = r.querySelector<HTMLElement>('.pt-abtest-interval');
      const dot = r.querySelector<HTMLElement>('.pt-abtest-dot');
      return bar && dot ? [bar.className, pct(bar.style.left), pct(bar.style.width), pct(dot.style.left)] : null;
    });
    // The furthest end is B's +78.9 %, at the right edge; zero is the middle.
    expect(marks[0]).toBeNull();
    expect(marks[1]).toEqual(['pt-abtest-interval is-good', 63.4, 36.6, 81.7]);
    expect(marks[2]).toEqual(['pt-abtest-interval is-unclear', 30.4, 33, 46.8]);
    expect(part(el, '.pt-abtest-axis')).toBe('-78.9% 0.0% +78.9%');
    expect(el.querySelector('.pt-abtest-track')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('reads a rise as bad news with better="down", in points with show="difference", and at another confidence', () => {
    const down = show(html('better="down"'), { test });
    expect(says(down)[0]![1]).toMatch(/^⚠ B does worse than A/);
    expect(down.querySelector('.pt-abtest-interval')!.className).toBe('pt-abtest-interval is-bad');
    expect(rows(show(html('show="difference"'), { test }))[1]![2]).toBe('+5.0 pts +2.1 pts to +7.9 pts');
    // At 99 %, z = 2.5758: 0.05 ± 0.038, still clear of zero.
    expect(rows(show(html('confidence="99"'), { test }))[1]![2]).toBe('+50.0% +12.0% to +88.0%');
  });

  it('compares means with their spread, and names a control', () => {
    const orders = source({ variant: 'String', n: 'UInt32', avg: 'Float64', sd: 'Float64' }, [
      ['New', 100, 53, 10],
      ['Old', 100, 50, 10],
    ]);
    const el = show('<pt-abtest data="orders" variant="variant" visitors="n" mean="avg" sd="sd" control="Old" format="money" show="difference"></pt-abtest>', { orders });
    // 3 ± 1.96 × √(100 / 100 + 100 / 100).
    expect(rows(el)).toEqual([
      ['New', '$53.00 n = 100', '+$3.00 +$0.23 to +$5.77'],
      ['Old Control', '$50.00 n = 100', '–'],
    ]);
    expect(says(el)[0]![1]).toBe('✓ New does better than Old: +$3.00 (+$0.23 to +$5.77, 95 % interval). p = 0.034');
  });

  it('adds up rows of the same variant, and warns when the cases are few', () => {
    const daily = source({ variant: 'String', visitors: 'UInt32', signups: 'UInt32' }, [
      ['A', 40, 3],
      ['B', 40, 6],
      ['A', 40, 2],
      ['B', 40, 5],
    ]);
    const el = show('<pt-abtest data="daily" variant="variant" visitors="visitors" conversions="signups"></pt-abtest>', { daily });
    expect(rows(el).map((r) => r[1])).toEqual(['6.3% 5 of 80', '13.8% 11 of 80']);
    // A has 5 conversions; B has 11, enough.
    expect(all(el, '.pt-chart-note').map(text)[0]).toBe('Few cases in A: the intervals are only a rough guide.');
  });

  it('says what is wrong with its data', () => {
    expect(text(show('<pt-abtest data="test" variant="variant" visitors="visitors"></pt-abtest>', { test }))).toContain('Name conversions (with visitors), or mean and sd.');
    expect(text(show(html('control="Z"'), { test }))).toContain('control: no variant is called "Z".');
    const odd = source({ variant: 'String', visitors: 'UInt32', signups: 'UInt32' }, [['A', 10, 20], ['B', 10, 1]]);
    expect(text(show('<pt-abtest data="odd" variant="variant" visitors="visitors" conversions="signups"></pt-abtest>', { odd }))).toContain('A has more conversions than visitors');
    const one = source({ variant: 'String', visitors: 'UInt32', signups: 'UInt32' }, [['A', 10, 2]]);
    expect(part(show('<pt-abtest data="one" variant="variant" visitors="visitors" conversions="signups"></pt-abtest>', { one }), '.pt-empty')).toBe('Only one variant: an A/B test needs two or more.');
  });
});

describe('pt-histogram with marks and a limit', () => {
  // 10 to 100 by tens: ranges of 20 from 0 to 120.
  const tens = source({ v: 'Int32' }, [10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((v) => [v]));
  const html = (more: string) => `<pt-histogram data="tens" value="v" ${more}></pt-histogram>`;

  it('draws lines at the median and a percentile, and at the limit, on an axis in the values themselves', () => {
    const el = show(html('marks="median, p90" limit="75"'), { tens });
    const o = lastChart().option;
    expect(o.xAxis[0].data).toEqual(['0 – 20', '20 – 40', '40 – 60', '60 – 80', '80 – 100', '100 – 120']);
    // A line on the axis of ranges would go to the middle of a range: the lines go on a hidden axis spanning them.
    expect(o.xAxis[1]).toEqual({ type: 'value', min: 0, max: 120, show: false });
    const lines = o.series[1].markLine.data as { xAxis: number; label: { formatter: string; distance: unknown } }[];
    expect(lines.map((l) => [l.xAxis, l.label.formatter])).toEqual([
      [55, 'median 55'],
      [91, 'p90 91'],
      [75, 'Limit 75'],
    ]);
    // The limit is within two ranges of the median: its label goes up a line.
    expect(lines.map((l) => l.label.distance)).toEqual([5, 5, [0, 18]]);
    expect(o.series[1].xAxisIndex).toBe(1);
    // The ranges past the limit in the signal colour, and the share past it in words.
    expect(o.series[0].data.map((d: number | { value: number }) => (typeof d === 'number' ? d : `${d.value}!`))).toEqual([1, 2, 2, 2, '2!', '1!']);
    expect(text(el.querySelector('.pt-histogram-says')).replace(/︎/g, '')).toBe('⚠ 30.0% of the rows (3) are over 75.');
    expect(lastChart().getDom().getAttribute('aria-label')).toMatch(/; median 55; p90 91; Limit 75\.$/);
    // The tooltip reads the bars, never the hidden series.
    expect(o.tooltip.formatter([{ seriesIndex: 1, dataIndex: 0, value: [0, 0] }, { seriesIndex: 0, dataIndex: 4, value: 2 }])).toBe('80 – 100<br>2 rows · 20.0%');
  });

  it('marks what is under the limit with better="up", and leaves the axis alone without marks', () => {
    const el = show(html('limit="75" better="up" limit-label="Minimum"'), { tens });
    expect(text(el.querySelector('.pt-histogram-says')).replace(/︎/g, '')).toBe('⚠ 70.0% of the rows (7) are under 75.');
    expect(lastChart().option.series[0].data.map((d: number | object) => typeof d !== 'number')).toEqual([true, true, true, false, false, false]);
    expect(lastChart().option.series[1].markLine.data[0].label.formatter).toBe('Minimum 75');
    show(html(''), { tens });
    expect(Array.isArray(lastChart().option.xAxis)).toBe(false);
    expect(text(show(html('marks="p999"'), { tens }))).toContain('marks: "p999" is not a mark.');
  });
});

describe('pt-leaderboard as a podium', () => {
  const runners = source({ who: 'String', points: 'Int32' }, [['C', 25], ['A', 100], ['E', 5], ['B', 50], ['D', 10]]);

  it('puts the first three on steps as tall as their values, and lists the rest from fourth', () => {
    const el = show('<pt-leaderboard data="runners" name="who" value="points" shape="podium"></pt-leaderboard>', { runners });
    const places = all(el, '.pt-podium-place');
    // First, second, third in the page; the style sheet puts the first in the middle.
    expect(places.map((p) => [p.className, part(p, '.pt-podium-name'), part(p, '.pt-podium-value'), p.querySelector<HTMLElement>('.pt-podium-step')!.style.height])).toEqual([
      ['pt-podium-place is-1', 'A', '100', '100px'],
      ['pt-podium-place is-2', 'B', '50', '68px'],
      ['pt-podium-place is-3', 'C', '25', '52px'],
    ]);
    const list = el.querySelector<HTMLOListElement>('.pt-leader')!;
    expect(list.start).toBe(4);
    expect(all(list, '.pt-leader-row').map((r) => [part(r, '.pt-leader-rank'), part(r, '.pt-leader-name')])).toEqual([
      ['4', 'D'],
      ['5', 'E'],
    ]);
    // In the order of the rows there is no podium.
    expect(show('<pt-leaderboard data="runners" name="who" value="points" shape="podium" sort="none"></pt-leaderboard>', { runners }).querySelector('.pt-podium')).toBeNull();
  });
});

describe('pt-timeline as a Gantt chart', () => {
  const projects = source({ team: 'String', project: 'String', starts: 'Date', ends: 'Date', done: 'Int32' }, [
    ['Web', 'Checkout', '2026-11-01', '2026-12-04', 80],
    ['Web', 'Search', '2026-12-07', '2027-01-15', 20],
    ['Data', 'Move', '2026-10-15', '2026-12-01', 100],
  ]);
  const html = (more = '') => `<pt-timeline data="projects" person="team" start="starts" end="ends" label="project" progress="done" ${more}></pt-timeline>`;

  it('fills each bar as far as done, draws today and names what is late', () => {
    const el = show(html('today="2026-12-09"'), { projects });
    const o = lastChart().option;
    // 0 to 100: read as percent.
    expect(o.series[0].data.map((d: { value: number[] }) => d.value.slice(3))).toEqual([
      [0.8, 1],
      [0.2, 0],
      [1, 0],
    ]);
    expect(o.series[0].markLine.data).toEqual([{ xAxis: Date.UTC(2026, 11, 9) }]);
    expect(o.series[0].markLine.label.formatter).toBe('Today');
    expect(text(el.querySelector('.pt-timeline-late')).replace(/︎/g, '')).toBe('⚠ Past their end and not done (1): Checkout.');
    expect(o.tooltip.formatter({ data: o.series[0].data[0] })).toContain('80.0% done<br>⚠︎ Past its end and not done');
  });

  it('draws the part done over the whole bar, and outlines a late one', () => {
    show(html('today="2026-12-09"'), { projects });
    const render = lastChart().option.series[0].renderItem;
    const api = (values: number[]) => ({
      value: (i: number) => values[i],
      coord: ([x]: number[]) => [x!, 50],
      size: () => [0, 40],
      style: () => ({ fill: '#047857' }),
    });
    const params = { coordSys: { x: 0, y: 0, width: 1000, height: 100 } };
    const late = render(params, api([0, 100, 300, 0.5, 1]));
    expect(late.type).toBe('group');
    expect(late.children.map((ch: { shape: { width: number }; style: { opacity?: number; stroke?: string } }) => [ch.shape.width, ch.style.opacity ?? null, ch.style.stroke ?? null])).toEqual([
      [200, 0.32, null],
      [100, null, null],
      [200, null, '#b93d0a'],
    ]);
    // Without progress, a plain bar as before.
    expect(render(params, api([0, 100, 300, -1, 0])).type).toBe('rect');
  });

  it('keeps its bars as before without progress, and says what is wrong with today', () => {
    show('<pt-timeline data="projects" person="team" start="starts" end="ends"></pt-timeline>', { projects });
    expect(lastChart().option.series[0].data[0].value).toHaveLength(3);
    expect(text(show(html('today="tomorrow"'), { projects }))).toContain('today: "tomorrow" is not a day.');
    show(html('today="now"'), { projects });
    expect(typeof lastChart().option.series[0].markLine.data[0].xAxis).toBe('number');
  });
});

describe('pt-month', () => {
  const events = source({ day: 'Date', until: 'Nullable(Date)', what: 'String', kind: 'String' }, [
    ['2026-12-03', null, 'Review', 'Meeting'],
    ['2026-12-07', '2026-12-08', 'Fair', 'Travel'],
    ['2026-12-10', null, 'One', 'Meeting'],
    ['2026-12-10', null, 'Two', 'Deadline'],
    ['2026-12-10', null, 'Three', 'Meeting'],
    ['2026-12-10', null, 'Four', 'Meeting'],
    ['2027-01-08', null, 'Kickoff', 'Meeting'],
  ]);
  const html = (more = '') => `<pt-month data="events" date="day" end="until" text="what" status="kind" tones="Deadline:warn" ${more}></pt-month>`;
  // A day's button (its number), and the cell it sits in with its events.
  const day = (el: Element, n: number) => all(el, '.pt-month-day').find((d) => text(d) === String(n))!;
  const cellOf = (el: Element, n: number) => day(el, n).parentElement!;

  it('lays out the month of the first event in weeks from the language’s first weekday', () => {
    const el = show(html(), { events });
    expect(part(el, '.pt-month-name')).toBe('December 2026');
    expect(all(el, 'thead th').map(text)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    // December 2026 starts on a Tuesday: two days of November before it, in five weeks.
    expect(all(el, 'tbody tr')).toHaveLength(5);
    // The 3rd has an event, and is the day picked at first.
    expect(all(el.querySelector('tbody tr')!, 'td').map((td) => td.className)).toEqual(['is-outside', 'is-outside', '', '', 'has-events is-picked', '', '']);
    const spanish = show(html(), { events }, { locale: 'es-ES' });
    expect(part(spanish, '.pt-month-name')).toBe('Diciembre de 2026');
    expect(all(spanish, 'thead th').map(text)[0]).toBe('Lun');
  });

  it('puts each event on its days, three at most in the grid, and names the day for screen readers', () => {
    const el = show(html(), { events });
    expect(all(cellOf(el, 7), '.pt-month-chips .pt-month-event').map(text)).toEqual(['Fair']);
    expect(all(cellOf(el, 8), '.pt-month-chips .pt-month-event').map(text)).toEqual(['Fair']);
    const busy = cellOf(el, 10);
    expect(all(busy, '.pt-month-chips .pt-month-event').map((e) => [text(e), e.className])).toEqual([
      ['One', 'pt-month-event'],
      ['Two', 'pt-month-event is-warn'],
      ['Three', 'pt-month-event'],
    ]);
    expect(part(busy, '.pt-month-more')).toBe('+1 more');
    // The button's name holds its visible text, the number; the events are read in the list under the grid.
    expect(day(el, 10).getAttribute('aria-label')).toBe('Thursday, December 10: 4 events');
    expect(busy.className).toBe('has-events');
    expect(day(el, 11).getAttribute('aria-label')).toBe('Friday, December 11: Nothing this day.');
  });

  it('lists the day picked under the grid, by click or with the arrow keys', () => {
    const el = show(html(), { events });
    // The first day with events is picked at first.
    expect(day(el, 3).getAttribute('aria-pressed')).toBe('true');
    expect(day(el, 3).tabIndex).toBe(0);
    expect(cellOf(el, 3).classList.contains('is-picked')).toBe(true);
    expect(part(el, '.pt-month-day-name')).toBe('Thursday, December 3');
    // A click on an event in the cell picks its day too.
    click(cellOf(el, 10).querySelector('.pt-month-event'));
    expect(cellOf(el, 3).classList.contains('is-picked')).toBe(false);
    expect(all(el, '.pt-month-list li').map(text)).toEqual(['One Meeting', 'Two Deadline', 'Three Meeting', 'Four Meeting']);
    expect(day(el, 3).tabIndex).toBe(-1);
    // Down a week, then left a day.
    el.querySelector('.pt-month-grid')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    el.querySelector('.pt-month-grid')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(part(el, '.pt-month-day-name')).toBe('Wednesday, December 16');
    expect(part(el, '.pt-month-none')).toBe('Nothing this day.');
  });

  it('goes to the months around it, as far as the events go', () => {
    const el = show(html(), { events });
    const [prev, next] = all(el, '.pt-month-step') as HTMLButtonElement[];
    expect([prev!.disabled, next!.disabled, prev!.getAttribute('aria-label')]).toEqual([true, false, 'Previous month']);
    click(next);
    expect(part(el, '.pt-month-name')).toBe('January 2027');
    expect(part(el, '.pt-month-day-name')).toBe('Friday, January 8');
    expect([prev!.disabled, next!.disabled]).toEqual([false, true]);
    // A month the page asks for, even without events.
    expect(part(show(html('month="2026-11"'), { events }), '.pt-month-name')).toBe('November 2026');
    expect(text(show(html('month="soon"'), { events }))).toContain('month: "soon" is not a month.');
  });
});

describe('pt-line-chart with scenarios', () => {
  const months = source({ month: 'Date', sales: 'Int32' }, [
    ['2026-08-01', 30],
    ['2026-09-01', 35],
    ['2026-10-01', 40],
  ]);

  it('carries the line on from its last value under each scenario, and says when each gets to the target', () => {
    const el = show('<pt-line-chart data="months" x="month" y="sales" scenarios="Flat:0%, High:10%" forecast="2" target="45"></pt-line-chart>', { months });
    const o = lastChart().option;
    expect(o.xAxis.data).toEqual(['2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']);
    expect(o.series.map((s: { name: string }) => s.name)).toEqual(['sales', 'Flat', 'High']);
    expect(o.series[1].data).toEqual([null, null, 40, 40, 40]);
    expect(o.series[2].data.map((v: number | null) => (v === null ? null : Math.round(v * 10) / 10))).toEqual([null, null, 40, 44, 48.4]);
    expect(o.series[2].lineStyle.type).toBe('dashed');
    expect(part(el, '.pt-scenarios')).toBe('Flat does not get there by Dec 2026. High gets there by Dec 2026.');
    // The axis reaches over the scenarios, not only the line.
    expect(o.yAxis.max).toBeUndefined();
  });

  it('says how the scenarios were made without a target, and what is wrong with one', () => {
    const el = show('<pt-line-chart data="months" x="month" y="sales" scenarios="Low:-1%, Base:2"></pt-line-chart>', { months });
    expect(lastChart().option.xAxis.data).toHaveLength(9);
    expect(part(el, '.pt-scenarios')).toBe('Scenarios, each growing by the same share every point from the last value: Low -1.0%, Base +2.0%.');
    expect(text(show('<pt-line-chart data="months" x="month" y="sales" scenarios="Mid"></pt-line-chart>', { months }))).toContain('scenarios: "Mid" is not valid');
  });
});

describe('pt-pace on working days', () => {
  // April 2026 starts on a Wednesday: ten days of 100, of which eight are weekdays.
  const april = source(
    { day: 'Date', sales: 'Int32' },
    Array.from({ length: 10 }, (_, i) => [`2026-04-${String(i + 1).padStart(2, '0')}`, 100]),
  );
  const html = (more: string) => `<pt-pace data="april" x="day" value="sales" ${more}></pt-pace>`;
  const figures = (el: Element) => all(el, '.pt-pace-figure').map(text);
  const says = (el: Element) => text(el.querySelector('.pt-pace-says')).replace(/︎/g, '');

  it('counts only weekdays: 1,000 over 8 of them, 14 to go, and what it needs per working day', () => {
    const el = show(html('target="3800" days="weekdays"'), { april });
    // 125 a weekday (the weekend's sales still add up), over the 14 weekdays left.
    expect(figures(el)[1]).toBe('At this pace 2,750 by Apr 30');
    expect(says(el)).toBe('⚠ At this pace it ends 1,050 short of the target. From now on it needs 200 a working day.');
    expect(part(el, '.pt-pace-days')).toBe('Counts Monday to Friday.');
    expect(says(show(html('target="2500" days="weekdays"'), { april }))).toMatch(/reaches the target on Apr 28\./);
  });

  it('keeps the chart on every day: the projection and the even pace stay flat at weekends', () => {
    show(html('target="3800" days="weekdays"'), { april });
    const [even, ahead] = lastChart().option.series as { data: (number | null)[] }[];
    expect(lastChart().option.xAxis.data).toHaveLength(30);
    // Apr 10 is a Friday, the 11th and 12th the weekend, the 13th a Monday.
    expect(ahead!.data.slice(9, 13)).toEqual([1000, 1000, 1000, 1125]);
    // The even pace: 3,800 over 22 weekdays, as many as have passed by each day.
    expect(even!.data.slice(2, 5).map((v) => Math.round(v!))).toEqual([518, 518, 518]);
  });

  it('leaves holidays out too, and says so', () => {
    const el = show(html('target="3800" days="weekdays" holidays="2026-04-13"'), { april });
    expect(figures(el)[1]).toBe('At this pace 2,625 by Apr 30');
    expect(part(el, '.pt-pace-days')).toBe('Counts Monday to Friday. Leaves out 1 holiday.');
    // A list for the whole year names only the holidays of this period that take a day: not May's, nor one on a Sunday.
    const year = show(html('target="3800" days="weekdays" holidays="2026-04-13, 2026-04-19, 2026-05-01, 2027-01-01"'), { april });
    expect(figures(year)[1]).toBe('At this pace 2,625 by Apr 30');
    expect(part(year, '.pt-pace-days')).toBe('Counts Monday to Friday. Leaves out 1 holiday.');
    expect(text(show(html('target="3800" holidays="Easter"'), { april }))).toContain('holidays: "Easter" is not a day.');
    // Every day counts by default, as before.
    expect(show(html('target="3800"'), { april }).querySelector('.pt-pace-days')).toBeNull();
  });
});

describe('pt-line-chart with a forecast by weekday', () => {
  // Two weeks from Monday 2 November: 100 on weekdays, 10 at weekends.
  const weeks = source(
    { day: 'Date', leads: 'Int32' },
    Array.from({ length: 14 }, (_, i) => [new Date(Date.UTC(2026, 10, 2 + i)).toISOString().slice(0, 10), i % 7 < 5 ? 100 : 10]),
  );

  it('forecasts each day as its weekday did in the last weeks', () => {
    const el = show('<pt-line-chart data="weeks" x="day" y="leads" forecast="7" forecast-by="weekday"></pt-line-chart>', { weeks });
    const o = lastChart().option;
    expect(o.xAxis.data.slice(14)).toEqual(['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22']);
    expect(o.series[1].data.slice(13)).toEqual([10, 100, 100, 100, 100, 100, 10, 10]);
    // Every Monday had the same: no spread, no band.
    expect(o.series[3].data.slice(14)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(part(el, '.pt-chart-note')).toBe('Forecast: each day is the average of the same weekday over the last 4 weeks; the band is where 8 values in 10 would fall.');
  });

  it('needs one point a day', () => {
    const months = source({ month: 'Date', n: 'Int32' }, [['2026-08-01', 1], ['2026-09-01', 2], ['2026-10-01', 3]]);
    expect(text(show('<pt-line-chart data="months" x="month" y="n" forecast="2" forecast-by="weekday"></pt-line-chart>', { months }))).toContain('forecast-by="weekday" needs one point a day');
  });
});

describe('durations, changes of rates in points, a split in a table and a ranking with more', () => {
  it('writes a duration from seconds as hours, minutes and seconds, past a day too', () => {
    const calls = source({ agent: 'String', talk: 'Int32' }, [['Ana', 5025], ['Luis', 13462488]]);
    const el = show('<pt-table data="calls" formats="talk:hms"></pt-table>', { calls });
    expect(all(el, 'tbody td.num').map(text)).toEqual(['01:23:45', '3739:34:48']);
    const kpi = show('<pt-kpi label="Talk time" data="calls" value="talk" format="hms"></pt-kpi>', { calls });
    expect(text(kpi.querySelector('.kpi-value'))).toBe('01:23:45');
    show('<pt-bar-chart data="calls" x="agent" y="talk" format="hms"></pt-bar-chart>', { calls });
    expect(lastChart().option.yAxis.axisLabel.formatter(3600)).toBe('01:00:00');
  });

  it('writes the change of a rate in percentage points with change="points"', () => {
    const rates = source({ rate: 'Float64', rate_prev: 'Float64', share: 'Float64', share_prev: 'Float64', n: 'Int32', n_prev: 'Int32' }, [[33, 30, 0.02, 0, 110, 100]]);
    const change = (html: string) => show(html, { rates }).querySelector('.pt-delta')!;
    const points = change('<pt-kpi label="Conversion" data="rates" value="rate" compare="rate_prev" format="pct" better="up" change="points"></pt-kpi>');
    expect(text(points)).toBe('▲ 3.0 pts ✓');
    expect(points.getAttribute('aria-label')).toBe('Up 3.0 pts vs previous period (30.0%), better');
    // Without it, the same change is a share of the rate before.
    expect(text(change('<pt-kpi label="Conversion" data="rates" value="rate" compare="rate_prev" format="pct" better="up"></pt-kpi>'))).toBe('▲ 10.0% ✓');
    // A ratio from nothing still has a change in points; an amount keeps its percentage.
    expect(text(change('<pt-kpi label="Share" data="rates" value="share" compare="share_prev" format="ratio" change="points"></pt-kpi>'))).toBe('▲ 2.0 pts');
    expect(text(change('<pt-kpi label="Sales" data="rates" value="n" compare="n_prev" format="int" change="points"></pt-kpi>'))).toBe('▲ 10.0%');
    const table = show('<pt-table data="rates" columns="rate" formats="rate:pct" compare="rate:rate_prev:up" change="points"></pt-table>', { rates });
    expect(text(table.querySelector('tbody .pt-delta'))).toBe('▲ 3.0 pts ✓');
  });

  const brands = source({ brand: 'String', leads: 'Int32', won: 'Int32', lost: 'Int32', open: 'Int32' }, [
    ['Alpha', 100, 50, 30, 20],
    ['Beta', 40, 10, 30, 0],
    ['Gamma', 0, 0, 0, 0],
  ]);

  it('draws several columns as one bar of 100 % in a cell of its own, named once in a legend', () => {
    const el = show('<pt-table data="brands" columns="brand,leads" split="won,lost,open" split-labels="Won,Lost,Open" split-header="Outcome"></pt-table>', { brands });
    expect(all(el, 'thead th').map(text)).toEqual(['brand', 'leads', 'Outcome']);
    expect(all(el, '.pt-split-legend li').map(text)).toEqual(['Won', 'Lost', 'Open']);
    expect(el.querySelector('.pt-split-legend')!.getAttribute('aria-label')).toBe('Outcome');
    const [alpha, beta, gamma] = all(el, 'tbody tr');
    expect(all(alpha!, '.pt-split > span').map((s) => s.getAttribute('style')!.split(';')[0])).toEqual(['flex: 0.50000 1 0%', 'flex: 0.30000 1 0%', 'flex: 0.20000 1 0%']);
    // An empty part draws nothing; the bar is a picture, and its parts are said in words.
    expect(all(beta!, '.pt-split > span')).toHaveLength(2);
    expect(beta!.querySelector('.pt-split')!.getAttribute('aria-hidden')).toBe('true');
    // Counts say their count as well as their share, even in a row whose parts add up to a hundred.
    expect(text(alpha!.querySelector('.pt-sr-only'))).toBe('Won: 50 · 50.0%, Lost: 30 · 30.0%, Open: 20 · 20.0%');
    expect(all(beta!, '.pt-split > span').map((s) => s.title)).toEqual(['Won: 10 · 25.0%', 'Lost: 30 · 75.0%']);
    expect(text(gamma!.lastElementChild)).toBe('');
  });

  it('says only the shares of parts that are shares, and leaves them out of the columns when none are given', () => {
    const mix = source({ brand: 'String', ai: 'Float64', sale: 'Float64' }, [['Alpha', 0.25, 0.75], ['Beta', 0.6, 0.4]]);
    const el = show('<pt-table data="mix" split="ai,sale"></pt-table>', { mix });
    expect(all(el, 'thead th').map(text)).toEqual(['brand', 'Split']);
    expect(all(el, 'tbody .pt-sr-only').map(text)).toEqual(['ai: 25.0%, sale: 75.0%', 'ai: 60.0%, sale: 40.0%']);
  });

  it('shades parts in an order from one colour, and needs two of them', () => {
    const el = show('<pt-table data="brands" columns="brand" split="won,lost,open" split-scale="bad"></pt-table>', { brands });
    expect(all(el, '.pt-split-key').map((k) => k.getAttribute('style'))).toEqual([
      'background: color-mix(in srgb, var(--bad) 25%, var(--surface))',
      'background: color-mix(in srgb, var(--bad) 63%, var(--surface))',
      'background: color-mix(in srgb, var(--bad) 100%, var(--surface))',
    ]);
    expect(text(show('<pt-table data="brands" split="won"></pt-table>', { brands }))).toContain(FAILED + 'split: name two columns or more. One column alone is a bar: use bars.');
    expect(text(show('<pt-table data="brands" split="won,nope"></pt-table>', { brands }))).toContain('split: "nope" is not a column of the data source.');
  });

  it('takes a colour of the page for each part, and goes after the column it is told', () => {
    const el = show('<pt-table data="brands" columns="brand,leads" split="won,lost,open" split-colors="s6, s1, neutral" split-after="brand"></pt-table>', { brands });
    expect(all(el, 'thead th').map(text)).toEqual(['brand', 'Split', 'leads']);
    expect(all(el, '.pt-split-key').map((k) => k.getAttribute('style'))).toEqual(['background: var(--s6)', 'background: var(--s1)', 'background: var(--neutral)']);
    const alpha = el.querySelector('tbody tr')!;
    expect(alpha.children[1]!.className).toBe('pt-split-cell');
    expect(text(alpha.children[2])).toBe('100');
    expect(text(show('<pt-table data="brands" split="won,lost,open" split-colors="s6,s1"></pt-table>', { brands }))).toContain('split-colors: give one colour per part (3 parts, 2 colours).');
    expect(text(show('<pt-table data="brands" split="won,lost,open" split-colors="s6,s1,red"></pt-table>', { brands }))).toContain('split-colors: "red" is not a colour.');
    expect(text(show('<pt-table data="brands" columns="brand" split="won,lost" split-after="leads"></pt-table>', { brands }))).toContain('split-after: "leads" is not one of the columns shown.');
  });

  it('names a total row of the data whose first cell is empty, and draws its split', () => {
    const withTotal = source({ brand: 'String', is_total: 'UInt8', leads: 'Int32', won: 'Int32', lost: 'Int32' }, [
      ['', 1, 140, 60, 80],
      ['Alpha', 0, 100, 50, 50],
      ['Beta', 0, 40, 10, 30],
    ]);
    const el = show('<pt-table data="withTotal" columns="brand,leads" split="won,lost" split-after="brand" total-row="is_total == 1" totals-label="Total"></pt-table>', { withTotal });
    const total = el.querySelector('tfoot tr')!;
    expect(text(total.children[0])).toBe('Total');
    expect(total.children[0]!.className).toContain('pt-total-label');
    expect(text(total.querySelector('.pt-sr-only'))).toBe('won: 60 · 42.9%, lost: 80 · 57.1%');
    expect(text(total.children[2])).toBe('140');
    // Without totals-label, it says how many rows it adds up.
    const plain = show('<pt-table data="withTotal" columns="brand,leads" total-row="is_total == 1"></pt-table>', { withTotal });
    expect(text(plain.querySelector('tfoot td'))).toBe('Total (2 rows)');
  });

  const team = source({ agent: 'String', site: 'String', shift: 'String', sales: 'Int32', calls: 'Int32', talk: 'Int32', ext: 'String' }, [
    ['Ana', 'Madrid', 'Morning', 50, 120, 5025, '101'],
    ['Luis', 'Lima', '', 100, 300, 7200, '102'],
  ]);

  it('ranks with more figures of each row, words from several columns, and a detail list behind each name', () => {
    const el = show(
      '<pt-leaderboard data="team" name="agent" value="sales" subtitle="site, shift" fields="calls,talk" headers="Calls,Talk time" formats="talk:hms" drill="calls" drill-row="extension:ext, site"></pt-leaderboard>',
      { team },
    );
    expect(all(el, '.pt-leader-sub').map(text)).toEqual(['Lima', 'Madrid · Morning']);
    expect(all(el, '.pt-leader-facts').map(text)).toEqual(['Calls 300 Talk time 02:00:00', 'Calls 120 Talk time 01:23:45']);
    const luis = el.querySelector<HTMLElement>('.pt-leader-name')!;
    expect(luis.getAttribute('role')).toBe('button');
    click(luis);
    expect(sent('drill')).toEqual([{ type: 'drill', name: 'calls', inputs: { extension: '102', site: 'Lima' }, title: 'Luis' }]);
    // On a podium too.
    const three = source({ agent: 'String', sales: 'Int32', ext: 'String' }, [['Ana', 50, '101'], ['Luis', 100, '102'], ['Marta', 30, '103']]);
    const podium = show('<pt-leaderboard data="three" name="agent" value="sales" shape="podium" drill="calls" drill-row="ext"></pt-leaderboard>', { three });
    click(podium.querySelector('.pt-podium-name'));
    expect(sent('drill').at(-1)).toEqual({ type: 'drill', name: 'calls', inputs: { ext: '102' }, title: 'Luis' });
    expect(text(show('<pt-leaderboard data="team" name="agent" value="sales" fields="calls,nope"></pt-leaderboard>', { team }))).toContain('fields: "nope" is not a column of the data source.');
  });
});
