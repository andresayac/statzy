import { describe, expect, it } from 'vitest';
import { DIFF_MAX_LINES, lineDiff } from '../../web/src/lib/line-diff';

/** Comparing a dataset's query with its saved version, line by line. */
describe('a line diff', () => {
  it('keeps what stayed and marks what went and what came, in order', () => {
    const before = 'SELECT campaign,\n  count() AS sales\nFROM orders\nGROUP BY campaign';
    const after = 'SELECT campaign,\n  sum(amount) AS sales\nFROM orders\nWHERE day >= {from:Date}\nGROUP BY campaign';
    expect(lineDiff(before, after)).toEqual([
      { kind: 'same', text: 'SELECT campaign,' },
      { kind: 'removed', text: '  count() AS sales' },
      { kind: 'added', text: '  sum(amount) AS sales' },
      { kind: 'same', text: 'FROM orders' },
      { kind: 'added', text: 'WHERE day >= {from:Date}' },
      { kind: 'same', text: 'GROUP BY campaign' },
    ]);
  });

  it('says nothing changed when nothing did, and gives up on very long texts', () => {
    expect(lineDiff('SELECT 1', 'SELECT 1')).toEqual([{ kind: 'same', text: 'SELECT 1' }]);
    expect(lineDiff('', 'SELECT 1')).toEqual([
      { kind: 'removed', text: '' },
      { kind: 'added', text: 'SELECT 1' },
    ]);
    expect(lineDiff('x', 'y\n'.repeat(DIFF_MAX_LINES + 1))).toBeNull();
  });
});
