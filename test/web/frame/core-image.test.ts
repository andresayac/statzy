import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../web/frame/runtime';
import '../../../plugins/core/index.js';
import { draw, listen, page, text } from './harness';

/* pt-image: an image uploaded to the dashboard, which the page sends with it as a data: address. */

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

beforeEach(() => listen());
afterEach(() => vi.restoreAllMocks());

const show = (html: string, assets: Record<string, string>) => draw(`<section data-block="b">${html}</section>`, { assets });

describe('pt-image', () => {
  it('shows its image, described, at the height asked, with its caption', () => {
    show('<pt-image src="0123456789abcdef" alt="Our logo" height="64" fit="cover" align="center" caption="Since 1998" title="Brand"></pt-image>', { '0123456789abcdef': PIXEL });
    const img = page()!.querySelector<HTMLImageElement>('.pt-image img')!;
    expect(img.getAttribute('src')).toBe(PIXEL);
    expect(img.alt).toBe('Our logo');
    expect([img.style.height, img.style.objectFit, img.style.width]).toEqual(['64px', 'cover', '100%']);
    expect(page()!.querySelector('.pt-image')!.className).toBe('pt-image pt-image-center');
    expect(text(page()!.querySelector('figcaption'))).toBe('Since 1998');
    expect(text(page()!.querySelector('.pt-component-title'))).toBe('Brand');
  });

  it('says its place waits for an image when the page has none for it', () => {
    show('<pt-image src="ffffffffffffffff" alt="Logo" height="2000"></pt-image><pt-image alt="Logo"></pt-image>', { '0123456789abcdef': PIXEL });
    const missing = Array.from(page()!.querySelectorAll<HTMLElement>('.pt-image-missing'));
    expect(missing.map(text)).toEqual(['No image yet: upload one in the block’s settings.', 'No image yet: upload one in the block’s settings.']);
    // Never taller than 800 px, whatever it asks.
    expect(missing[0]!.style.minHeight).toBe('800px');
    expect(page()!.querySelector('img')).toBeNull();
  });

  it('takes only images as data: addresses from the page, never another address', () => {
    show('<pt-image src="aaaaaaaaaaaaaaaa" alt="a"></pt-image><pt-image src="bbbbbbbbbbbbbbbb" alt="b"></pt-image><pt-image src="cccccccccccccccc" alt="c"></pt-image>', {
      aaaaaaaaaaaaaaaa: 'https://example.com/tracker.png',
      bbbbbbbbbbbbbbbb: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      cccccccccccccccc: 'data:text/html;base64,PGgxPmhpPC9oMT4=',
    });
    expect(page()!.querySelector('img')).toBeNull();
    expect(page()!.querySelectorAll('.pt-image-missing')).toHaveLength(3);
  });
});
