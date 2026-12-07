import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchStrips } from '../../web/src/stripFades';

/*
 * Strips that scroll sideways say which way they have more, and keep their
 * selected item in view. jsdom lays out nothing: the widths are played here.
 */

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));

describe('a strip wider than its box', () => {
  it('marks the edge that has more, and follows its scrolling', async () => {
    let left = 0;
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('tabs') ? 600 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('tabs') ? 300 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('tabs') ? left : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'set').mockImplementation(function (this: HTMLElement, v: number) {
      if (this.classList.contains('tabs')) left = v;
    });
    document.body.innerHTML = '<div class="tabs" role="tablist"><button role="tab" aria-selected="true">A</button><button role="tab">B</button></div>';
    watchStrips();
    await flush();
    const strip = document.querySelector<HTMLElement>('.tabs')!;
    expect(strip.getAttribute('data-more')).toBe('right');
    left = 150;
    strip.dispatchEvent(new Event('scroll'));
    expect(strip.getAttribute('data-more')).toBe('both');
    left = 300;
    strip.dispatchEvent(new Event('scroll'));
    expect(strip.getAttribute('data-more')).toBe('left');
  });

  it('says nothing when everything fits', async () => {
    document.body.innerHTML = '<div class="tabs"><button>A</button></div>';
    watchStrips();
    await flush();
    expect(document.querySelector('.tabs')!.hasAttribute('data-more')).toBe(false);
  });
});
