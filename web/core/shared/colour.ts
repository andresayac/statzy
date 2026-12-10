import { fail } from '../define';
import { make } from './dom';
import { axisFormat } from './format';

/**
 * Colours of a chart's series, in order. When the first series stands alone
 * (one bar measure under its lines) it takes the page's accent and the others
 * the rest of the palette, so no two series share a colour.
 */
export function seriesColors(ctx, n, accentFirst?) {
  const palette = ctx.theme.series;
  const first = accentFirst ? ctx.theme.single || palette[0] : null;
  const rest = palette.filter(function (col) { return col !== first; });
  const out = [];
  for (let i = 0; i < n; i++) out.push(i === 0 && first ? first : rest[(first ? i - 1 : i) % rest.length]);
  return out;
}

/** A theme colour (#rrggbb or #rgb) made see-through: the shade of a cell over any background. */
export function tint(color, alpha) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color).trim());
  if (!hex) return '';
  const h = hex[1].length === 3 ? hex[1].replace(/./g, '$&$&') : hex[1];
  const n = parseInt(h, 16);
  return 'rgba(' + (n >> 16) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + alpha.toFixed(3) + ')';
}

/** Dark or light text, whichever reads better on a colour (#rrggbb). */
export function textOn(color) {
  const hex = /^#([0-9a-f]{6})$/i.exec(String(color).trim());
  if (!hex) return '#15171b';
  const n = parseInt(hex[1], 16);
  const lin = function (c) {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const l = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  // Contrast against near-black and white: the larger wins.
  return (l + 0.05) / 0.0526 >= 1.05 / (l + 0.05) ? '#15171b' : '#ffffff';
}

/**
 * A scale of shades from the page's soft accent to its accent, with its two
 * ends in numbers under the chart: the value of a cell is also in its
 * tooltip, and in the cell itself when there are few.
 */
export function shadeScale(ctx, min, max, format) {
  const c = ctx.theme.color;
  const fmt = axisFormat(ctx, format);
  const s = scaleOf(ctx, min, max);
  return {
    type: 'continuous',
    min: s.min,
    max: s.max,
    // Its two ends in numbers, beside the bar of shades.
    text: [fmt(s.max), fmt(s.min)],
    calculable: false,
    orient: 'horizontal',
    left: 'center',
    bottom: 0,
    itemWidth: 10,
    itemHeight: 140,
    inRange: { color: s.colors },
    textStyle: { color: c.muted, fontSize: 11 },
    formatter: function (v) { return fmt(v); },
  };
}

/**
 * The shades a range of values is drawn in: from the soft accent to the accent;
 * or, when the values cross zero (a profit and loss, a change), from the
 * signal colour through the surface to the accent, even around zero, so a
 * loss never reads as a small gain.
 */
export function scaleOf(ctx, min, max) {
  const c = ctx.theme.color;
  if (min < 0 && max > 0) {
    const m = Math.max(-min, max);
    return { min: -m, max: m, colors: [c.bad, c.surface, c.accent] };
  }
  return { min: min, max: max > min ? max : min + 1, colors: [c.accentSoft, c.accent] };
}

// ---- statuses and their tones ------------------------------------------------

const TONES = ['good', 'warn', 'bad'];

/**
 * tones="Paid:good, Late:warn, Failed:bad": which statuses read as good news, as a warning or as bad
 * news; the rest are neutral. A tone that is none of the three is said, with an example.
 */
export function tonesOf(ctx) {
  const tones = new Map();
  ctx.list('tones').forEach(function (item) {
    const i = item.lastIndexOf(':');
    const tone = i > 0 ? item.slice(i + 1).trim() : '';
    if (TONES.indexOf(tone) < 0) fail(ctx, 'attr.pair', { attribute: 'tones', item: item, example: 'Paid:good, Late:warn, Failed:bad' });
    tones.set(item.slice(0, i).trim(), tone);
  });
  return tones;
}

/** A status as a tag in its tone; the style sheet gives a warning or bad one its sign. */
export function statusTag(text, tone) {
  return make('span', 'chip ' + (tone || 'pt-plain'), text);
}
