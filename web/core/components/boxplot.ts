import { define } from '../define';
import { addTitle, between, empty, join, leftOut, make, nameOf, note, spoken, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';
import { quantile } from '../shared/rows';

// ---- pt-boxplot ------------------------------------------------------------

const BOX_LIMIT = 12;

/** Dots drawn per row for values far from the rest. */
const BOX_OUTLIERS = 24;

define('pt-boxplot', {
  render: function (ctx) {
    const table = ctx.data();
    const valueCol = ctx.attr('value');
    const groupCol = ctx.attr('group');
    addTitle(ctx);
    const index = new Map();
    const groups = [];
    table.rows.forEach(function (r) {
      const v = ctx.toNumber(r[valueCol]);
      if (v === null) return;
      const key = groupCol ? nameOf(r[groupCol]) : '';
      let group = index.get(key);
      if (!group) {
        group = { name: key, values: [], row: r };
        index.set(key, group);
        groups.push(group);
      }
      group.values.push(v);
    });
    if (!groups.length) return empty(ctx);
    // Amounts in several currencies have no scale in common.
    const format = fixFormat(ctx, ctx.attr('format'), table.rows);
    if (format === null) return mixedCurrencies(ctx);
    groups.forEach(function (g) {
      const s = g.values.sort(function (a, b) { return a - b; });
      g.q1 = quantile(s, 0.25);
      g.median = quantile(s, 0.5);
      g.q3 = quantile(s, 0.75);
      // The whiskers reach the last values within a box and a half of the box; what lies beyond is far from the rest.
      const reach = (g.q3 - g.q1) * 1.5;
      g.low = s.filter(function (v) { return v >= g.q1 - reach; })[0];
      g.high = s.filter(function (v) { return v <= g.q3 + reach; }).pop();
      g.far = s.filter(function (v) { return v < g.low || v > g.high; });
      g.min = s[0];
      g.max = s[s.length - 1];
    });
    if (ctx.attr('sort') === 'median') groups.sort(function (a, b) { return b.median - a.median; });
    const shown = groups.slice(0, between(ctx, 'limit', BOX_LIMIT, 1, 30));
    const min = Math.min.apply(null, shown.map(function (g) { return g.min; }));
    const max = Math.max.apply(null, shown.map(function (g) { return g.max; }));
    const at = function (v) { return (max > min ? (v - min) / (max - min) : 0.5) * 100; };
    const show = function (v) { return ctx.format(v, format, table.rows); };
    const placed = function (cls, from, to?) {
      const part = make('i', cls);
      part.style.left = at(from) + '%';
      if (to !== undefined) part.style.width = at(to) - at(from) + '%';
      return part;
    };
    const list = make('ul', 'pt-box' + (groupCol ? '' : ' is-single'));
    shown.forEach(function (g) {
      const track = make('span', 'pt-box-track');
      track.setAttribute('aria-hidden', 'true');
      track.appendChild(placed('pt-box-whisker', g.low, g.high));
      track.appendChild(placed('pt-box-box', g.q1, g.q3));
      track.appendChild(placed('pt-box-median', g.median));
      g.far.slice(0, BOX_OUTLIERS).forEach(function (v) { track.appendChild(placed('pt-box-far', v)); });
      // The median in numbers, and how many rows it is the middle of.
      const figures = join(make('span', 'pt-box-figures'), [
        make('span', 'pt-box-value', show(g.median)),
        make('span', 'pt-box-count', ctx.t('box.median') + ' · ' + ctx.t('histogram.rows', { n: ctx.format(g.values.length, 'int') })),
      ]);
      // The rest of the drawing in words: where the values go, and where half of them are.
      let words = ctx.t('box.aria', { low: show(g.min), high: show(g.max), q1: show(g.q1), q3: show(g.q3) });
      if (g.far.length) words += '; ' + ctx.t('box.far', { n: g.far.length });
      const li = join(make('li', 'pt-box-row'), [groupCol ? make('span', 'pt-box-name', g.name) : null, track, figures, spoken(', ' + words)]);
      li.title = words;
      if (ctx.mark) ctx.mark(li, { label: g.name || ctx.attr('title') || valueCol, column: valueCol, row: g.row });
      list.appendChild(li);
    });
    // The two ends of the scale, under the boxes: a last row of the same grid, which is not an item.
    const axis = make('li', 'pt-box-axis');
    axis.setAttribute('aria-hidden', 'true');
    axis.appendChild(join(make('span'), [make('span', '', show(min)), make('span', '', show(max))]));
    list.appendChild(axis);
    ctx.el.appendChild(list);
    // Not everyone has read a box plot before: one line says how.
    note(ctx, ctx.t('box.key'));
    leftOut(ctx, shown.length, groups.length);
    truncatedNote(ctx, table, true);
  },
});
