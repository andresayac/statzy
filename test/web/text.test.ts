import { describe, expect, it } from 'vitest';
import { fold, matches } from '../../web/src/lib/text';

describe('searching text', () => {
  it('leaves accents and case aside', () => {
    expect(fold('José Núñez')).toBe('jose nunez');
    expect(fold('PERÚ')).toBe('peru');
    expect(matches('José Núñez', 'jose')).toBe(true);
    expect(matches('Perú', ' PERU ')).toBe(true);
    expect(matches('Lima', 'jose')).toBe(false);
  });

  it('finds everything for an empty search', () => {
    expect(matches('anything', '')).toBe(true);
    expect(matches('anything', '   ')).toBe(true);
  });
});
