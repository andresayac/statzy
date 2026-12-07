import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../web/frame/runtime';
import '../../../plugins/core/index.js';
import { charts, fakeEcharts } from './fake-echarts';
import { click, draw, listen, page, send, source, text } from './harness';

/*
 * Tables, pivots and trees wider than their block: one box that scrolls
 * sideways, a named region the keyboard can reach while it overflows, and
 * shades at the edges with more to see. What a search or a sort did is said to
 * screen readers. jsdom lays out nothing: the widths are played here.
 */

let over = false;
let scrolled = 0;

beforeEach(() => {
  listen();
  charts.length = 0;
  window.echarts = fakeEcharts;
  over = false;
  scrolled = 0;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('pt-scroll') ? 300 : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('pt-scroll') ? (over ? 900 : 300) : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('pt-scroll') ? scrolled : 0;
  });
});

afterEach(() => {
  send({ type: 'select-mode', on: false });
  vi.restoreAllMocks();
});

function show(html: string, data: Record<string, unknown>) {
  draw(`<section data-block="b">${html}</section>`, { data });
  return page()!.querySelector<HTMLElement>('.pt-component')!;
}

const wide = source({ store: 'String', a: 'Int32', b: 'Int32', c: 'Int32' }, [
  ['North', 1, 2, 3],
  ['South', 4, 5, 6],
]);

describe('a table wider than its block', () => {
  it('is a named region the keyboard can scroll, with a shade on the side that has more', () => {
    over = true;
    const el = show('<pt-table data="w" title="Stores"></pt-table>', { w: wide });
    const box = el.querySelector<HTMLElement>('.pt-scroll')!;
    expect(box.querySelector('table')).not.toBeNull();
    expect(box.tabIndex).toBe(0);
    expect(box.getAttribute('role')).toBe('region');
    expect(box.getAttribute('aria-label')).toBe('Stores, scrolls sideways');
    const frame = el.querySelector('.pt-scroll-frame')!;
    expect(frame.classList.contains('pt-can-right')).toBe(true);
    expect(frame.classList.contains('pt-can-left')).toBe(false);
    scrolled = 600;
    box.dispatchEvent(new Event('scroll'));
    expect(frame.classList.contains('pt-can-right')).toBe(false);
    expect(frame.classList.contains('pt-can-left')).toBe(true);
  });

  it('is no region at all when it fits', () => {
    const el = show('<pt-table data="w"></pt-table>', { w: wide });
    const box = el.querySelector<HTMLElement>('.pt-scroll')!;
    expect(box.hasAttribute('tabindex')).toBe(false);
    expect(box.hasAttribute('role')).toBe(false);
    expect(el.querySelector('.pt-scroll-frame')!.className).toBe('pt-scroll-frame');
  });

  it('scrolls the same way as a pivot or a tree', () => {
    over = true;
    const months = source({ region: 'String', month: 'String', revenue: 'Int32' }, [
      ['North', 'Jan', 1],
      ['North', 'Feb', 2],
    ]);
    const pivot = show('<pt-pivot data="m" rows="region" columns="month" value="revenue" title="Revenue"></pt-pivot>', { m: months });
    expect(pivot.querySelector('.pt-scroll')!.getAttribute('aria-label')).toBe('Revenue, scrolls sideways');
    const levels = source({ stage: 'String', status: 'String', n: 'Int32' }, [['A', 'x', 1]]);
    const tree = show('<pt-tree data="l" levels="stage,status" value="n"></pt-tree>', { l: levels });
    expect(tree.querySelector('.pt-scroll table')).not.toBeNull();
    expect(tree.querySelector('.pt-scroll')!.getAttribute('role')).toBe('region');
  });

  it('keeps the label of its total row on one line', () => {
    const el = show('<pt-table data="w" totals="a,b"></pt-table>', { w: wide });
    const label = el.querySelector('tfoot td');
    expect(label?.classList.contains('pt-total-label')).toBe(true);
    expect(text(label)).toBe('Total (2 rows)');
  });
});

describe('what a search or a sort did', () => {
  it('is said to screen readers', async () => {
    vi.useFakeTimers();
    try {
      const el = show('<pt-table data="w" search="true" headers="Store,A,B,C"></pt-table>', { w: wide });
      const status = el.querySelector('.pt-sr-only[role="status"]')!;
      expect(text(status)).toBe('');
      click(Array.from(el.querySelectorAll('thead button')).find((b) => text(b).startsWith('A'))!);
      expect(status.textContent).toBe('Sorted by A, descending');
      const input = el.querySelector<HTMLInputElement>('input[type="search"]')!;
      input.value = 'nor';
      input.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(status.textContent).toBe('Rows that match: 1');
      input.value = 'zzz';
      input.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(status.textContent).toBe(text(el.querySelector('tbody .pt-empty')));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a tree with nothing to fold', () => {
  it('offers no Expand all or Collapse all', () => {
    const flat = source({ stage: 'String', n: 'Int32' }, [['A', 1], ['B', 2]]);
    const el = show('<pt-tree data="f" levels="stage" value="n"></pt-tree>', { f: flat });
    expect(el.querySelector('.pt-tree-tools')).toBeNull();
    const deep = source({ stage: 'String', status: 'String', n: 'Int32' }, [['A', 'x', 1]]);
    const folds = show('<pt-tree data="d" levels="stage,status" value="n"></pt-tree>', { d: deep });
    expect(folds.querySelector('.pt-tree-tools')).not.toBeNull();
  });
});
