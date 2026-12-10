import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../web/frame/runtime';
import { draw, listen, page, source, text } from './harness';

/* A what-if parameter in the frame: a number among the filters, read whole in text and in calculations. */

const sales = source(
  { campaign: 'String', revenue: 'Float64' },
  [
    ['A', 1000],
    ['B', 500],
  ],
);

beforeEach(() => listen());
afterEach(() => vi.restoreAllMocks());

describe('a what-if parameter', () => {
  it('is shown and worked into calculations, and the page follows it when drawn again', () => {
    const html = `<section data-block="a">
      <p id="rate">{{filters.growth}}</p>
      <p id="total">{{sum(s.revenue) * (1 + filters.growth / 100)|money0}}</p>
      <ul><li data-each="r in s" class="row">{{r.campaign}}: {{r.revenue * filters.growth / 100|int}}</li></ul>
      <p id="field">[{{filters.growth.from}}]</p>
    </section>`;
    draw(html, { data: { s: sales }, filters: { growth: 10 }, currency: 'EUR' });
    expect(text(page()!.querySelector('#rate'))).toBe('10');
    expect(text(page()!.querySelector('#total'))).toBe('€1,650');
    expect(Array.from(page()!.querySelectorAll('.row')).map(text)).toEqual(['A: 100', 'B: 50']);
    // A number has no fields: missing, as any value is.
    expect(text(page()!.querySelector('#field'))).toBe('[–]');
    draw(html, { data: { s: sales }, filters: { growth: 20 }, currency: 'EUR' });
    expect(text(page()!.querySelector('#total'))).toBe('€1,800');
  });
});

describe('a number range', () => {
  it('shows its ends, an open one as –', () => {
    draw('<section data-block="a"><p id="r">{{filters.amount.from|num}} to {{filters.amount.to|num}}</p></section>', { filters: { amount: { from: 1500, to: null } } });
    expect(text(page()!.querySelector('#r'))).toBe('1,500 to –');
  });
});
