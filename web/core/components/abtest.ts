import { define, fail } from '../define';
import { statusTag } from '../shared/colour';
import { addTitle, empty, join, make, nameOf, note, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';

// ---- pt-abtest -------------------------------------------------------------

/** The share of a normal curve below z (Φ), to within 1e-7 (Abramowitz and Stegun 26.2.17). */
function normalBelow(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const tail = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - tail : tail;
}

/** The z that leaves the rest of each confidence level outside, half on each side. */
const Z_FOR = { 90: 1.6449, 95: 1.96, 99: 2.5758 };

/** Fewer cases than this (conversions, or the rest; or rows, for means) and the normal curve is only a rough guide. */
const FEW_CASES = 10;

const FEW_ROWS = 30;

define('pt-abtest', {
  render: function (ctx) {
    const table = ctx.data();
    const variantCol = ctx.attr('variant');
    const visitorsCol = ctx.attr('visitors');
    const conversionsCol = ctx.attr('conversions');
    const meanCol = ctx.attr('mean');
    const sdCol = ctx.attr('sd');
    if (!conversionsCol && !(meanCol && sdCol)) fail(ctx, 'abtest.measure');
    const means = !conversionsCol;
    let level = Number(ctx.attr('confidence') || 95);
    const z = Z_FOR[level] || Z_FOR[95];
    if (!Z_FOR[level]) level = 95;
    const downIsGood = ctx.attr('better') === 'down';
    addTitle(ctx);
    // One group per variant. Counts of the same variant add up (rows by day); a mean cannot.
    const index = new Map();
    let groups = [];
    table.rows.forEach(function (r) {
      const n = ctx.toNumber(r[visitorsCol]);
      if (n === null) return;
      const name = nameOf(r[variantCol]);
      let g = index.get(name);
      if (g && means) fail(ctx, 'abtest.twice', { name: name });
      if (!g) {
        g = { name: name, n: 0, x: 0, rows: [] };
        index.set(name, g);
        groups.push(g);
      }
      g.n += n;
      g.rows.push(r);
      if (means) {
        g.mean = ctx.toNumber(r[meanCol]);
        g.sd = ctx.toNumber(r[sdCol]);
      } else {
        g.x += ctx.toNumber(r[conversionsCol]) || 0;
      }
    });
    groups = groups.filter(function (g) { return g.n > 0 && (!means || (g.mean !== null && g.sd !== null)); });
    if (!groups.length) return empty(ctx);
    const named = ctx.attr('control');
    const control = named ? index.get(named) : groups[0];
    if (!control || groups.indexOf(control) < 0) fail(ctx, 'abtest.noControl', { name: named });
    if (groups.length < 2) return empty(ctx, ctx.t('abtest.one'));
    const format = means ? fixFormat(ctx, ctx.attr('format'), table.rows) : 'ratio';
    if (format === null) return mixedCurrencies(ctx);
    groups.forEach(function (g) {
      if (!means && (g.x < 0 || g.x > g.n)) fail(ctx, 'abtest.counts', { name: g.name });
      if (means && g.sd < 0) fail(ctx, 'abtest.counts', { name: g.name });
      g.value = means ? g.mean : g.x / g.n;
      // The variance of its estimate: of a proportion, or of a mean from its spread.
      g.v = means ? (g.sd * g.sd) / g.n : (g.value * (1 - g.value)) / g.n;
      g.few = means ? g.n < FEW_ROWS : Math.min(g.x, g.n - g.x) < FEW_CASES;
    });
    // The change against the control as a share of it, unless the page asks for the plain difference (or the control is nothing).
    const relative = (ctx.attr('show') || 'lift') === 'lift' && control.value > 0;
    const scale = relative ? 1 / control.value : 1;
    const change = function (v) {
      const sign = v > 0 ? '+' : '';
      if (relative) return sign + ctx.format(v, 'ratio');
      if (!means) return sign + ctx.t('abtest.points', { n: ctx.format(v * 100, 'dec1') });
      return sign + ctx.format(v, format, table.rows);
    };
    const pFormat = new Intl.NumberFormat(ctx.locale, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    const pText = function (p) { return p < 0.001 ? ctx.t('abtest.pBelow', { p: pFormat.format(0.001) }) : ctx.t('abtest.p', { p: pFormat.format(p) }); };
    // Each variant against the control: the difference, its interval, and how likely so large a one is by chance.
    // The interval and the p value come from the same spread, so they always agree.
    const tests = new Map();
    groups.forEach(function (g) {
      if (g === control) return;
      const d = g.value - control.value;
      const se = Math.sqrt(g.v + control.v);
      const low = d - z * se;
      const high = d + z * se;
      const p = se > 0 ? 2 * (1 - normalBelow(Math.abs(d) / se)) : d === 0 ? 1 : 0;
      const clear = low > 0 || high < 0;
      tests.set(g, { d: d * scale, low: low * scale, high: high * scale, p: p, clear: clear, good: clear && low > 0 !== downIsGood });
    });
    let reach = 0;
    tests.forEach(function (t) { reach = Math.max(reach, Math.abs(t.low), Math.abs(t.high)); });
    const at = function (v) { return 50 + (reach > 0 ? (v / reach) * 50 : 0); };
    const rangeOf = function (t) { return ctx.t('abtest.range', { low: change(t.low), high: change(t.high) }); };
    const list = make('ul', 'pt-abtest');
    groups.forEach(function (g) {
      const t = tests.get(g);
      const name = join(make('span', 'pt-abtest-name'), [make('span', '', g.name), g === control ? statusTag(ctx.t('abtest.control'), '') : null]);
      const counts = means
        ? ctx.t('abtest.n', { n: ctx.format(g.n, 'int') })
        : ctx.t('abtest.of', { x: ctx.format(g.x, 'int'), n: ctx.format(g.n, 'int') });
      const figures = join(make('span', 'pt-abtest-figures'), [make('span', 'pt-abtest-value', ctx.format(g.value, format, g.rows)), make('span', 'pt-abtest-counts', counts)]);
      const track = make('span', 'pt-abtest-track');
      track.setAttribute('aria-hidden', 'true');
      const lift = make('span', 'pt-abtest-lift');
      if (t) {
        const tone = !t.clear ? 'is-unclear' : t.good ? 'is-good' : 'is-bad';
        const bar = make('i', 'pt-abtest-interval ' + tone);
        bar.style.left = at(t.low) + '%';
        bar.style.width = at(t.high) - at(t.low) + '%';
        const dot = make('i', 'pt-abtest-dot ' + tone);
        dot.style.left = at(t.d) + '%';
        track.appendChild(bar);
        track.appendChild(dot);
        join(lift, [make('span', 'pt-abtest-change' + (t.clear ? (t.good ? ' good' : ' bad') : ''), change(t.d)), make('span', 'pt-abtest-range', rangeOf(t))]);
        lift.title = pText(t.p);
      } else {
        lift.appendChild(make('span', 'pt-abtest-range', '–'));
      }
      const li = join(make('li', 'pt-abtest-row' + (g === control ? ' is-control' : '')), [name, figures, track, lift]);
      if (ctx.mark) ctx.mark(li, { label: g.name, column: means ? meanCol : conversionsCol, row: g.rows[0] });
      list.appendChild(li);
    });
    // The two ends of the scale and its middle, under the intervals: a last row of the same grid, which is not an item.
    const axis = make('li', 'pt-abtest-axis');
    axis.setAttribute('aria-hidden', 'true');
    axis.appendChild(join(make('span'), [make('span', '', change(-reach)), make('span', '', change(0).replace(/^\+/, '')), make('span', '', change(reach))]));
    list.appendChild(axis);
    ctx.el.appendChild(list);
    // What it means, a sentence per variant, with its sign as well as its colour.
    const says = make('div', 'pt-abtest-says');
    tests.forEach(function (t, g) {
      const vars = { name: g.name, control: control.name, lift: change(t.d), range: rangeOf(t), level: level };
      const line = !t.clear
        ? make('p', '', '– ' + ctx.t('abtest.unclear', vars))
        : make('p', t.good ? 'good' : 'bad', (t.good ? '✓ ' : '⚠︎ ') + ctx.t(t.good ? 'abtest.better' : 'abtest.worse', vars));
      line.appendChild(make('span', 'pt-abtest-p', ' ' + pText(t.p)));
      says.appendChild(line);
    });
    ctx.el.appendChild(says);
    const few = groups.filter(function (g) { return g.few; }).map(function (g) { return g.name; });
    if (few.length) note(ctx, ctx.t('abtest.few', { list: few.join(', ') }));
    note(ctx, ctx.t('abtest.key', { level: level }));
    truncatedNote(ctx, table, true);
  },
});
