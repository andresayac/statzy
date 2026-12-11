import { DAY_MS, parseDate } from './rows';

/**
 * The team's calendar on a time chart (FEAT-13): events="on" (or a kind, or
 * several separated by commas) marks the launches, incidents, campaigns,
 * holidays and notes the team wrote down: a thin dotted line on a day, a light
 * band over days, each named on hover and in the chart's table. Members only:
 * on a share link the frame gets no events, and nothing is drawn.
 */

/** A label as the chart library takes it: one named like a property of every object is kept apart (as chart.ts does). */
function chartText(text) {
  const s = String(text);
  return Object.prototype.hasOwnProperty.call(Object.prototype, s) ? s + '\u2060' : s;
}

/** What each chart marks, by its drawing: for its description and its table. */
const marked = new WeakMap();

/** The events a chart's events attribute asks for: every kind with "on", else those kinds; none without it. */
export function eventsWanted(ctx) {
  const want = (ctx.attr('events') || '').trim().toLowerCase();
  if (!want || want === 'off' || want === 'false') return [];
  const all = typeof ctx.events === 'function' ? ctx.events() : [];
  if (want === 'on' || want === 'true' || want === 'all') return all;
  const kinds = want.split(',').map(function (k) { return k.trim(); });
  return all.filter(function (e) { return kinds.indexOf(e.kind) >= 0; });
}

function dayNumber(text) {
  const d = parseDate(text);
  return d ? Math.floor(d.getTime() / DAY_MS) : null;
}

/**
 * Where each event falls among a chart's categories, when they are dates in order: the category of its day, or the
 * last one before it (a week, a month); a band to the category of its last day. Events outside the chart are left out.
 */
export function eventPlaces(ctx, column, categories, events) {
  if (!events.length || !categories.length) return [];
  const kind = ctx.kind(column);
  if (kind !== 'date' && kind !== 'datetime') return [];
  const days = categories.map(dayNumber);
  if (days.some(function (d, i) { return d === null || (i > 0 && d < days[i - 1]); })) return [];
  const step = days.length > 1 ? Math.max(1, days[days.length - 1] - days[days.length - 2]) : 1;
  const first = days[0];
  const end = days[days.length - 1] + step - 1;
  const at = function (d) {
    let found = -1;
    for (let k = 0; k < days.length && days[k] <= d; k++) found = k;
    return found;
  };
  const out = [];
  events.forEach(function (e) {
    const a = dayNumber(e.day);
    const b = e.end_day ? dayNumber(e.end_day) : a;
    if (a === null || b === null || b < first || a > end) return;
    const i = at(Math.max(a, first));
    const j = at(Math.min(b, end));
    if (i < 0) return;
    out.push({ index: i, end: j > i ? j : null, event: e });
  });
  return out;
}

/**
 * Draws the events on a chart's option, on its first series: lines on the category axis (x, or y for horizontal
 * bars), bands over days. Kept for the chart's description and table (eventNotes).
 */
export function markEvents(ctx, chart, option, places, horizontal) {
  const host = chart.getDom();
  marked.delete(host);
  if (!places.length || !option.series || !option.series.length) return;
  const c = ctx.theme.color;
  const axis = horizontal ? 'yAxis' : 'xAxis';
  const label = function (text) {
    return { show: false, formatter: chartText(text), color: c.ink, backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: 4, padding: [3, 6], fontSize: 11, position: horizontal ? 'insideEndBottom' : 'insideEndTop' };
  };
  const series = option.series[0];
  const lines = places.filter(function (p) { return p.end === null; }).map(function (p) {
    const item = { name: p.event.label, lineStyle: { color: c.muted, type: 'dotted', width: 1.25, opacity: 0.9 }, label: label(p.event.label), emphasis: { label: { show: true }, lineStyle: { width: 2 } } };
    item[axis] = p.index;
    return item;
  });
  if (lines.length) {
    // Beside a target line on the same series: its own items keep their look, and the events answer the pointer.
    const mark = series.markLine || { symbol: 'none', data: [] };
    mark.symbol = 'none';
    mark.silent = false;
    mark.data = (mark.data || []).concat(lines);
    series.markLine = mark;
  }
  const bands = places.filter(function (p) { return p.end !== null; }).map(function (p) {
    const from = { name: p.event.label, itemStyle: { color: c.accentSoft, opacity: 0.45 }, label: label(p.event.label), emphasis: { label: { show: true } } };
    const to = {};
    from[axis] = p.index;
    to[axis] = p.end;
    return [from, to];
  });
  if (bands.length) series.markArea = { silent: false, data: bands };
  const notes = new Map();
  places.forEach(function (p) {
    const last = p.end === null ? p.index : p.end;
    for (let i = p.index; i <= last; i++) notes.set(i, notes.has(i) ? notes.get(i) + '; ' + p.event.label : p.event.label);
  });
  marked.set(host, { notes: notes, places: places });
}

/** The events a chart marks, by row of its table (null when none), or null when it marks none. */
export function eventNotes(chart) {
  const m = marked.get(chart.getDom());
  return m ? m.notes : null;
}

/** The events a chart marks, said for those who cannot see it: each one's words and where it falls. */
export function eventsSaid(ctx, chart, labelAt) {
  const m = marked.get(chart.getDom());
  if (!m) return '';
  return ctx.t('chart.eventsAria', {
    list: m.places.map(function (p) { return p.event.label + ' (' + labelAt(p.index) + (p.end !== null ? ' – ' + labelAt(p.end) : '') + ')'; }).join('; '),
  });
}
