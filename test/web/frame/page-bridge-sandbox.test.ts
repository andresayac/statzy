import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_BRIDGE } from '../../../src/pages';
import { listen, posted, sent } from './harness';

/*
 * The platform's script where the sandbox takes things from a page: storage
 * that throws (an opaque origin has none), and a frame that a page as tall as
 * the frame itself would grow forever. Loaded once here, into a window whose
 * storage throws as a sandboxed page's does.
 */

/** The height the page measures: what the document's box says. */
let tall = 0;

beforeAll(() => {
  listen();
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, {
      configurable: true,
      get() {
        throw new DOMException('The document is sandboxed and lacks the allow-same-origin flag.', 'SecurityError');
      },
    });
  }
  vi.spyOn(document.documentElement, 'getBoundingClientRect').mockImplementation(() => ({ height: tall }) as DOMRect);
  new Function(PAGE_BRIDGE)();
});

beforeEach(() => {
  posted.length = 0;
});

/** The page is now this tall: the bridge measures it as on load. */
const grow = (height: number) => {
  tall = height;
  window.dispatchEvent(new Event('load'));
};
const heights = () => sent('height').map((m) => m['height']);

describe('the platform’s script in a sandboxed page', () => {
  it('gives the page storage that lasts while it is open, where the sandbox gives none', () => {
    for (const storage of [window.localStorage, window.sessionStorage]) {
      expect(storage.getItem('choice')).toBeNull();
      storage.setItem('choice', 'weekly');
      storage.setItem('n', 3 as unknown as string);
      expect(storage.getItem('choice')).toBe('weekly');
      // Values are kept as text, as a browser's storage keeps them.
      expect(storage.getItem('n')).toBe('3');
      expect(storage.length).toBe(2);
      expect(storage.key(0)).toBe('choice');
      expect(storage.key(5)).toBeNull();
      storage.removeItem('choice');
      expect(storage.getItem('choice')).toBeNull();
      storage.clear();
      expect(storage.length).toBe(0);
    }
    // Each one its own.
    window.localStorage.setItem('only', 'local');
    expect(window.sessionStorage.getItem('only')).toBeNull();
  });

  it('tells the frame its height, and stops growing a page that grows with its frame', () => {
    grow(500);
    grow(500);
    // The same height is said once.
    expect(heights()).toEqual([500]);
    // A page of 100vh and a margin: each answer makes it the same step taller.
    for (const h of [600, 700, 800, 900, 1000, 1100]) grow(h);
    expect(heights()).toEqual([500, 600, 700, 800]);
    // A page that shrinks is measured again, from where it is.
    grow(400);
    grow(450);
    grow(700);
    expect(heights()).toEqual([500, 600, 700, 800, 400, 450, 700]);
  });
});
