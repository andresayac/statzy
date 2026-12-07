import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../web/frame/runtime';
import '../../../plugins/core/index.js';
import { charts, fakeEcharts } from './fake-echarts';
import { draw, listen, page, send, source, text } from './harness';

/*
 * Key figures as large as their card lets them be: smaller when a long amount
 * does not fit, then in short form, never on two lines nor over the next card;
 * the exact value always in the title and for screen readers. jsdom lays out
 * nothing, so the widths a browser would measure are played here.
 */

// The frame's style sheet sets the figure's size; jsdom does not load it.
const sheet = document.createElement('style');
sheet.textContent = '.kpi-value { font-size: 28px; }';
document.head.appendChild(sheet);

let room = 0;
/** Width of one character of a figure at 28 px. */
const CHAR = 15;

beforeEach(() => {
  listen();
  charts.length = 0;
  window.echarts = fakeEcharts;
  room = 0;
  // A figure needs CHAR px per character at 28 px, less as its font gets smaller; its card gives it `room`.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('kpi-value') ? room : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (!this.classList.contains('kpi-value')) return 0;
    const size = parseFloat(this.style.fontSize) || 28;
    const shown = this.querySelector('[aria-hidden="true"]')?.textContent ?? this.textContent ?? '';
    return Math.round(shown.length * CHAR * (size / 28));
  });
});

afterEach(() => {
  send({ type: 'select-mode', on: false });
  vi.restoreAllMocks();
});

const totals = source({ revenue: 'Float64', orders: 'Int32', big: 'Float64' }, [[12_345_678.9, 1015, 987_654_321_987.12]]);

function figure(html: string, data: Record<string, unknown> = { totals }) {
  draw(`<section data-block="b">${html}</section>`, { data });
  return page()!.querySelector<HTMLElement>('.kpi-value')!;
}

describe('a key figure in its card', () => {
  it('stays at the page’s size, with no title, when it fits', () => {
    room = 220;
    const v = figure('<pt-kpi label="Revenue" data="totals" value="revenue" format="money:USD"></pt-kpi>');
    expect(v.style.fontSize).toBe('');
    expect(text(v)).toBe('$12,345,678.90');
    expect(v.title).toBe('');
  });

  it('gets smaller when it does not fit, down to what its card allows', () => {
    // 14 characters: 210 px at 28 px.
    room = 180;
    const v = figure('<pt-kpi label="Revenue" data="totals" value="revenue" format="money:USD"></pt-kpi>');
    expect(v.style.fontSize).toBe('24px');
    expect(text(v)).toBe('$12,345,678.90');
    expect(v.title).toBe('$12,345,678.90');
  });

  it('is written in short form, with its currency, rather than below 22 px; the exact value is what screen readers hear', () => {
    room = 120;
    const v = figure('<pt-kpi label="Revenue" data="totals" value="revenue" format="money:USD"></pt-kpi>');
    expect(text(v.querySelector('[aria-hidden="true"]'))).toBe('$12.3M');
    // Six characters fit 120 px at 28 px.
    expect(v.style.fontSize).toBe('');
    expect(v.querySelector('.pt-sr-only')!.textContent).toBe('$12,345,678.90');
    expect(v.title).toBe('$12,345,678.90');
  });

  it('keeps the drill hint in the title of a figure that opens its rows', () => {
    room = 180;
    const v = figure('<pt-kpi label="Revenue" data="totals" value="revenue" format="money:USD" drill="rows"></pt-kpi>');
    expect(v.title).toBe('$12,345,678.90 · Show the rows behind this figure');
  });

  it('fits a sparkline’s figure the same way', () => {
    room = 80;
    const daily = source({ day: 'Date', revenue: 'Float64' }, [['2026-11-01', 1_000_000], ['2026-11-02', 12_345_678.9]]);
    draw('<section data-block="b"><div class="kpis"><pt-sparkline label="Revenue" data="daily" x="day" y="revenue" format="money0:EUR"></pt-sparkline></div></section>', { data: { daily } });
    const v = page()!.querySelector<HTMLElement>('.kpi-value')!;
    expect(text(v.querySelector('[aria-hidden="true"]'))).toBe('€12.3M');
  });

  it('puts a row of figures at one size, the smallest any of them needs', () => {
    room = 180;
    draw(
      `<section data-block="b"><div class="kpis">
        <pt-kpi label="Revenue" data="totals" value="revenue" format="money:USD"></pt-kpi>
        <pt-kpi label="Orders" data="totals" value="orders" format="int"></pt-kpi>
        <pt-kpi label="Market" data="totals" value="big" format="money:USD"></pt-kpi>
      </div></section>`,
      { data: { totals } },
    );
    const values = Array.from(page()!.querySelectorAll<HTMLElement>('.kpi-value'));
    // The market size is written short ($987.7B), at its size; the revenue needs 24 px: all three at 24 px.
    expect(values.map((v) => v.style.fontSize)).toEqual(['24px', '24px', '24px']);
    expect(text(values[2]!.querySelector('[aria-hidden="true"]'))).toBe('$987.7B');
    expect(text(values[1])).toBe('1,015');
  });

  it('says why a figure with no rows shows a dash', () => {
    room = 200;
    figure('<pt-kpi label="Revenue" data="none" value="revenue"></pt-kpi>', { none: source({ revenue: 'Float64' }, []) });
    const card = page()!.querySelector('.kpi')!;
    expect(text(card.querySelector('.kpi-value'))).toBe('–');
    expect(text(card.querySelector('.kpi-note'))).toBe('No data for this selection.');
  });
});
