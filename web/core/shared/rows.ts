/** "a:b, c:d" -> [["a","b"],["c","d"]]; a lone "a" pairs with itself. */
export function pairs(list) {
  return list.map(function (item) {
    const i = item.indexOf(':');
    return i > 0 ? [item.slice(0, i).trim(), item.slice(i + 1).trim()] : [item.trim(), item.trim()];
  });
}

/** A date or date-time as written (2026-11-05, 2026-11-05 14:30:00), read as UTC so it is shown as written. */
export function parseDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(value));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
  return Number.isNaN(d.getTime()) ? null : d;
}

const YEAR_MS = 365 * 86400000;

/**
 * Labels for a date axis, chosen from its values: day and month; the time when
 * date-times are not all at midnight; a short year when the values cover a
 * year or more; month and year when every value is the first of a month.
 * Null when the column does not hold dates.
 */
export function dateLabels(ctx, column, values) {
  const kind = ctx.kind(column);
  if (kind !== 'date' && kind !== 'datetime') return null;
  let min = Infinity;
  let max = -Infinity;
  const distinct = new Set();
  let withTime = false;
  let firsts = true;
  values.forEach(function (v) {
    const d = parseDate(v);
    if (!d) return;
    const t = d.getTime();
    if (t < min) min = t;
    if (t > max) max = t;
    distinct.add(t);
    if (d.getUTCHours() || d.getUTCMinutes()) withTime = true;
    if (d.getUTCDate() !== 1) firsts = false;
  });
  if (!distinct.size) return null;
  withTime = withTime && kind === 'datetime';
  const monthly = !withTime && firsts && distinct.size > 1;
  const options: Intl.DateTimeFormatOptions = monthly ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' };
  if (!monthly && max - min >= YEAR_MS) options.year = '2-digit';
  if (withTime) {
    options.hour = '2-digit';
    options.minute = '2-digit';
  }
  options.timeZone = 'UTC';
  const f = new Intl.DateTimeFormat(ctx.locale, options);
  return function (value) {
    const d = parseDate(value);
    return d ? f.format(d) : String(value);
  };
}

// ---- shared by the components below -------------------------------------

/** Category labels of an x column: dates in the page's words, a dash for an empty value. */
export function categoryLabels(ctx, x, rows) {
  const dateLabel = dateLabels(ctx, x, rows.map(function (r) { return r[x]; }));
  return rows.map(function (r) {
    const v = r[x];
    if (v === null || v === undefined || v === '') return '–';
    return dateLabel ? dateLabel(v) : String(v);
  });
}

/** Rows in the order of their x column when it holds dates or numbers; otherwise as they come. */
export function inOrder(ctx, x, rows) {
  const kind = ctx.kind(x);
  if (kind !== 'date' && kind !== 'datetime' && kind !== 'number') return rows.slice();
  const key = function (r) {
    if (kind === 'number') return ctx.toNumber(r[x]);
    const d = parseDate(r[x]);
    return d ? d.getTime() : null;
  };
  return rows
    .map(function (r, i) { return { r: r, k: key(r), i: i }; })
    .sort(function (a, b) {
      // Rows without a value go last, in the order they came.
      if (a.k === null || b.k === null) return a.k === null ? (b.k === null ? a.i - b.i : 1) : -1;
      return a.k - b.k || a.i - b.i;
    })
    .map(function (e) { return e.r; });
}

/** A round step near a size: 1, 2 or 5 times a power of ten. */
export function niceStep(size) {
  if (!(size > 0)) return 1;
  const power = Math.pow(10, Math.floor(Math.log10(size)));
  const f = size / power;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * power;
}

/** The first rows, and "Other" with the sum of the rest, past a limit. */
export function keepLargest(ctx, items, limit) {
  if (items.length <= limit) return items;
  const kept = items.slice(0, limit - 1);
  const rest = items.slice(limit - 1).reduce(function (acc, item) { return acc + item.value; }, 0);
  kept.push({ name: ctx.t('chart.other'), value: rest, other: true });
  return kept;
}

// ---- pt-calendar -----------------------------------------------------------

export const DAY_MS = 86400000;

/** The value a share of the way through sorted values: between two of them, in proportion. */
export function quantile(sorted, q) {
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}
