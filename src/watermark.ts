/**
 * The watermark of an incremental extract (DATA-8): the highest value of a
 * column (a date, a date and time, or a whole number) among the rows already
 * in the extract's table. Each run reads the rows from it on, through a
 * parameter of the dataset of the same type.
 *
 * Databases give these values in several spellings: 2026-12-10, 2026-12-10
 * 14:05:09, 2026-12-10T14:05:09.123456+00, 9007199254740993 as digits. A
 * watermark is kept in one spelling that sorts as the values do (time to the
 * nanosecond, a time zone dropped: the database gives and reads its values in
 * the same one), and bound to the parameter as the parameter takes it: a day,
 * a date and time to the second, digits.
 */

export const WATERMARK_TYPES = ['date', 'datetime', 'int'] as const;
export type WatermarkType = (typeof WATERMARK_TYPES)[number];

/** A watermark: digits for whole numbers, YYYY-MM-DDTHH:MM:SS.fffffffff for times. */
export type Watermark = string;

const TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?/;
const DIGITS = /^-?\d{1,80}$/;

/** A column's value as a watermark; null for an empty value or one that is not of the type. */
export function watermarkOf(value: unknown, type: WatermarkType): Watermark | null {
  if (value === null || value === undefined) return null;
  if (type === 'int') {
    const text = typeof value === 'number' ? (Number.isInteger(value) ? String(value) : '') : typeof value === 'bigint' ? value.toString() : typeof value === 'string' ? value.trim() : '';
    if (!DIGITS.test(text)) return null;
    // Without leading zeros, so equal numbers are equal watermarks.
    return text.replace(/^(-?)0+(?=\d)/, '$1').replace(/^-0$/, '0');
  }
  const text = value instanceof Date ? value.toISOString() : typeof value === 'string' ? value.trim() : '';
  const m = TIME.exec(text);
  if (!m) return null;
  const [, y, mo, d, hh = '00', mi = '00', ss = '00', frac = ''] = m;
  return `${y}-${mo}-${d}T${hh}:${mi}:${ss}.${frac.padEnd(9, '0')}`;
}

/** Negative when a comes before b, positive after, 0 when equal. */
export function compareWatermarks(a: Watermark, b: Watermark): number {
  if (DIGITS.test(a) && DIGITS.test(b)) {
    const x = BigInt(a);
    const y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/**
 * The value the parameter receives for a watermark, `overlap` minutes before
 * it for times (a day takes whole days): a day, a date and time to the second,
 * or digits.
 */
export function bindValue(w: Watermark, type: WatermarkType, overlapMinutes = 0): string {
  if (type === 'int') return w;
  const m = TIME.exec(w)!;
  const [, y, mo, d, hh = '00', mi = '00', ss = '00'] = m;
  let at = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mi), Number(ss));
  if (type === 'date') {
    at -= Math.ceil(overlapMinutes / 1440) * 86_400_000;
    const t = new Date(at);
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  }
  at -= overlapMinutes * 60_000;
  const t = new Date(at);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
}

/** A watermark as people read it: the day, the date and time (with its fraction when it has one), or the number. */
export function watermarkText(w: Watermark, type: WatermarkType): string {
  if (type === 'int') return w;
  const [day, time = ''] = w.split('T');
  if (type === 'date') return day!;
  const [hms, frac = ''] = time.split('.');
  const kept = frac.replace(/0+$/, '');
  return `${day} ${hms}${kept ? `.${kept}` : ''}`;
}

/** What a run of rows gives: the rows to write, the new watermark, and whether more rows wait beyond them. */
export interface WatermarkPage {
  rows: unknown[][];
  watermark: Watermark | null;
  behind: boolean;
}

/** Why rows of a run cannot be taken: the column is missing, holds another type, or a cut result cannot be read in steps. */
export class WatermarkProblem extends Error {
  constructor(
    readonly reason: 'not_ordered' | 'stuck' | 'type',
    readonly example = '',
  ) {
    super(reason);
  }
}

/**
 * The rows of a run to write, and the watermark after them. `stored`: the
 * watermark before the run. `keyed`: rows replace those with the same key, so
 * rows from the watermark on are all taken; otherwise only rows after it are
 * (they were read from it on, to be sure none is missed). `cut`: the run read
 * as many rows as it may: in order of the column, the rows of the last value
 * read are left for the next run (more of them may follow), which starts after
 * the rows written; out of order, nothing can be known to be complete.
 */
export function pageOf(rows: unknown[][], index: number, type: WatermarkType, stored: Watermark | null, keyed: boolean, cut: boolean): WatermarkPage {
  const marks = rows.map((r) => {
    const v = r[index];
    const w = watermarkOf(v, type);
    if (w === null && v !== null && v !== undefined && String(v).trim() !== '') throw new WatermarkProblem('type', String(v).slice(0, 60));
    return w;
  });
  let taken = rows.map((_, i) => i);
  if (cut) {
    for (let i = 1, last: Watermark | null = null; i <= marks.length; i++) {
      const w = marks[i - 1]!;
      if (w === null) continue;
      if (last !== null && compareWatermarks(w, last) < 0) throw new WatermarkProblem('not_ordered');
      last = w;
    }
    const lastMark = [...marks].reverse().find((w) => w !== null) ?? null;
    if (lastMark === null) throw new WatermarkProblem('stuck');
    taken = taken.filter((i) => marks[i] === null || compareWatermarks(marks[i]!, lastMark) < 0);
    if (!taken.some((i) => marks[i] !== null)) throw new WatermarkProblem('stuck', watermarkText(lastMark, type));
  }
  if (!keyed && stored !== null) taken = taken.filter((i) => marks[i] === null || compareWatermarks(marks[i]!, stored) > 0);
  let high = stored;
  for (const i of taken) {
    const w = marks[i];
    if (w !== null && w !== undefined && (high === null || compareWatermarks(w, high) > 0)) high = w;
  }
  if (cut && stored !== null && high !== null && compareWatermarks(high, stored) <= 0) throw new WatermarkProblem('stuck', watermarkText(stored, type));
  return { rows: taken.map((i) => rows[i]!), watermark: high, behind: cut };
}
