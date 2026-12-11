import { describe, expect, it } from 'vitest';
import { bindValue, compareWatermarks, pageOf, watermarkOf, WatermarkProblem, watermarkText } from '../src/watermark.js';

/** The watermark of an incremental extract: the highest value already written, in one spelling that sorts as the values do. */

describe('a watermark', () => {
  it('reads the spellings databases give a time in, to the nanosecond and without a time zone', () => {
    expect(watermarkOf('2026-12-10', 'date')).toBe('2026-12-10T00:00:00.000000000');
    expect(watermarkOf('2026-12-10 14:05:09', 'datetime')).toBe('2026-12-10T14:05:09.000000000');
    expect(watermarkOf('2026-12-10T14:05:09.123456+00', 'datetime')).toBe('2026-12-10T14:05:09.123456000');
    expect(watermarkOf('2026-12-10 14:05', 'datetime')).toBe('2026-12-10T14:05:00.000000000');
    expect(watermarkOf(new Date('2026-12-10T14:05:09.500Z'), 'datetime')).toBe('2026-12-10T14:05:09.500000000');
    expect(watermarkOf('yesterday', 'datetime')).toBeNull();
    expect(watermarkOf(null, 'date')).toBeNull();
  });

  it('reads whole numbers as their digits, past 2^53 too, and compares them as numbers', () => {
    expect(watermarkOf(42, 'int')).toBe('42');
    expect(watermarkOf('0042', 'int')).toBe('42');
    expect(watermarkOf(9007199254740993n, 'int')).toBe('9007199254740993');
    expect(watermarkOf(4.5, 'int')).toBeNull();
    expect(watermarkOf('12a', 'int')).toBeNull();
    expect(compareWatermarks('9', '10')).toBeLessThan(0);
    expect(compareWatermarks('9007199254740993', '9007199254740992')).toBeGreaterThan(0);
    expect(compareWatermarks('-5', '3')).toBeLessThan(0);
    expect(compareWatermarks('2026-12-09T23:59:59.999999999', '2026-12-10T00:00:00.000000000')).toBeLessThan(0);
  });

  it('binds as the parameter takes it, an overlap before it, and reads as people write it', () => {
    const w = watermarkOf('2026-12-10 00:30:15.25', 'datetime')!;
    expect(bindValue(w, 'datetime')).toBe('2026-12-10 00:30:15');
    expect(bindValue(w, 'datetime', 60)).toBe('2026-12-09 23:30:15');
    expect(bindValue(watermarkOf('2026-03-01', 'date')!, 'date', 60)).toBe('2026-02-28');
    expect(bindValue('1200', 'int')).toBe('1200');
    expect(watermarkText(w, 'datetime')).toBe('2026-12-10 00:30:15.25');
    expect(watermarkText(watermarkOf('2026-12-10 08:00:00', 'datetime')!, 'datetime')).toBe('2026-12-10 08:00:00');
    expect(watermarkText(w, 'date')).toBe('2026-12-10');
  });
});

describe('the rows of a run', () => {
  const rows = (...times: (string | null)[]) => times.map((at, i) => [i + 1, at]);

  it('without keys, keeps only rows after the watermark; with keys, every row read', () => {
    const stored = watermarkOf('2026-12-02 10:00:00', 'datetime');
    const read = rows('2026-12-02 10:00:00', '2026-12-03 10:00:00', null);
    expect(pageOf(read, 1, 'datetime', stored, false, false)).toEqual({ rows: [[2, '2026-12-03 10:00:00'], [3, null]], watermark: '2026-12-03T10:00:00.000000000', behind: false });
    expect(pageOf(read, 1, 'datetime', stored, true, false).rows).toHaveLength(3);
    // Nothing new: the watermark stays.
    expect(pageOf([], 1, 'datetime', stored, false, false)).toEqual({ rows: [], watermark: stored, behind: false });
  });

  it('cut at its limit and in order, leaves the rows of the last value for the next run', () => {
    const read = rows('2026-12-01', '2026-12-02', '2026-12-03', '2026-12-03');
    expect(pageOf(read, 1, 'date', null, false, true)).toEqual({
      rows: [
        [1, '2026-12-01'],
        [2, '2026-12-02'],
      ],
      watermark: '2026-12-02T00:00:00.000000000',
      behind: true,
    });
  });

  it('cut out of order, or all on one value, or holding another type, cannot be taken', () => {
    const problem = (fn: () => unknown) => {
      try {
        fn();
      } catch (err) {
        return err instanceof WatermarkProblem ? { reason: err.reason, example: err.example } : err;
      }
      return null;
    };
    expect(problem(() => pageOf(rows('2026-12-03', '2026-12-01', '2026-12-04'), 1, 'date', null, false, true))).toEqual({ reason: 'not_ordered', example: '' });
    expect(problem(() => pageOf(rows('2026-12-03', '2026-12-03'), 1, 'date', null, true, true))).toEqual({ reason: 'stuck', example: '2026-12-03' });
    // Rows read again before the watermark fill the run: it cannot move on.
    const stored = watermarkOf('2026-12-05', 'date');
    expect(problem(() => pageOf(rows('2026-12-04', '2026-12-05', '2026-12-06'), 1, 'date', stored, true, true))).toEqual({ reason: 'stuck', example: '2026-12-05' });
    expect(problem(() => pageOf(rows('2026-12-03', 'soon'), 1, 'date', null, false, false))).toEqual({ reason: 'type', example: 'soon' });
  });
});
