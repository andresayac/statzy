import { chartText } from './chart';
import { niceStep } from './rows';

/**
 * Change against the previous period. The arrow follows the change; the
 * colour says whether it is better (better="up" or "down"), and so does a
 * sign after it (✓ better, ⚠ worse), for whoever cannot tell the colours
 * apart; changes under 5 %, or with better="none", stay grey. Screen readers
 * hear it in words: "Up 12.0 % vs previous period, worse".
 */
export function delta(ctx, current, previous, better, format, rows, versus, mode) {
  const cur = ctx.toNumber(current);
  const prev = ctx.toNumber(previous);
  // change="points": a rate's change in percentage points (8.5 % → 9.8 % is +1.3 points, not +15.3 %).
  // Only for rates: points of an amount mean nothing.
  const points = mode === 'points' && /^(pct|ratio)$/.test(format || '');
  if (cur === null || prev === null || (prev === 0 && !points)) return null;
  // What the change is against: the previous period, or (a trend) its first point.
  const against = versus || ctx.t('kpi.previous');
  const diff = (cur - prev) * (format === 'ratio' ? 100 : 1);
  const change = points ? diff : (cur - prev) / Math.abs(prev);
  // Whether it is a change worth a colour: 5 % of what it was, also when written in points.
  const notable = prev === 0 ? cur !== 0 : Math.abs((cur - prev) / prev) >= 0.05;
  let tone = 'flat';
  if ((better === 'up' || better === 'down') && notable) tone = (change > 0) === (better === 'up') ? 'good' : 'bad';
  const pct = points ? ctx.t('delta.points', { value: ctx.format(Math.abs(diff), 'dec1') }) : ctx.format(Math.abs(change), 'ratio');
  const span = document.createElement('span');
  span.className = 'pt-delta ' + tone;
  span.textContent = (change > 0 ? '▲ ' : change < 0 ? '▼ ' : '') + pct + (tone === 'good' ? ' ✓' : tone === 'bad' ? ' ⚠︎' : '');
  let said = change > 0 ? ctx.t('delta.up', { value: pct }) : change < 0 ? ctx.t('delta.down', { value: pct }) : ctx.t('delta.same');
  const prevText = ctx.format(prev, format, rows);
  // The value it is compared with is read out too, as a mouse reads it in the title.
  said += ' ' + against + ' (' + prevText + ')';
  if (tone !== 'flat') said += ', ' + ctx.t(tone === 'good' ? 'delta.better' : 'delta.worse');
  span.setAttribute('role', 'img');
  span.setAttribute('aria-label', said);
  span.title = against + ': ' + prevText;
  span.dataset.was = prevText;
  return span;
}

// ---- reference lines, shared by the charts above ------------------------------

/** A dashed line across a chart at a value (a goal, a budget), with its name and value at its end. */
export function targetMark(ctx, value, name, format, horizontal, position?) {
  const c = ctx.theme.color;
  const at = {};
  at[horizontal ? 'xAxis' : 'yAxis'] = value;
  return {
    silent: true,
    symbol: 'none',
    lineStyle: { color: c.ink, type: 'dashed', width: 1, opacity: 0.75 },
    label: { color: c.ink, fontSize: 11, position: position || 'insideEndTop', formatter: chartText(name + ' ' + ctx.format(value, format)) },
    data: [at],
  };
}

/** A value axis that reaches a line drawn across it, when the data stays short of it (with room for its label). */
export function reachTarget(axis, value, lo, hi) {
  const room = function (v) {
    const step = niceStep(Math.abs(v) / 5);
    return Math.ceil((Math.abs(v) * 1.08) / step) * step;
  };
  if (value > hi) axis.max = room(value);
  if (value < lo) axis.min = -room(value);
}

/**
 * target="10000" on a bar or line chart: the line across it, named by target-label, the value axis
 * reaching it, and the chart's description saying it. Returns the mark for the first series, or null.
 */
export function chartTarget(ctx, axis, format, horizontal, values) {
  const target = ctx.number('target', NaN);
  if (!Number.isFinite(target)) return null;
  let lo = 0;
  let hi = 0;
  values.forEach(function (v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  });
  reachTarget(axis, target, lo, hi);
  return targetMark(ctx, target, ctx.attr('target-label') || ctx.t('chart.target'), format, horizontal);
}

/** The chart's description, with its reference line said too. */
export function saidTarget(ctx, chart, format) {
  const target = ctx.number('target', NaN);
  if (!Number.isFinite(target)) return;
  const host = chart.getDom();
  host.setAttribute('aria-label', (host.getAttribute('aria-label') || '') + ' ' + ctx.t('chart.targetAria', { name: ctx.attr('target-label') || ctx.t('chart.target'), value: ctx.format(target, format) }));
}
