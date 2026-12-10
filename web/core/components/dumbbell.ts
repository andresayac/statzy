import { define } from '../define';
import { delta } from '../shared/compare';
import { addTitle, between, empty, join, leftOut, make, nameOf, spoken, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';

// ---- pt-dumbbell -----------------------------------------------------------

const DUMBBELL_LIMIT = 12;

define('pt-dumbbell', {
  render: function (ctx) {
    const table = ctx.data();
    const nameCol = ctx.attr('name');
    const fromCol = ctx.attr('from');
    const toCol = ctx.attr('to');
    const better = ctx.attr('better') || 'none';
    const fromLabel = ctx.attr('from-label') || ctx.t('dumbbell.from');
    const toLabel = ctx.attr('to-label') || ctx.t('dumbbell.to');
    addTitle(ctx);
    const items = [];
    table.rows.forEach(function (r) {
      const a = ctx.toNumber(r[fromCol]);
      const b = ctx.toNumber(r[toCol]);
      if (a !== null || b !== null) items.push({ row: r, name: nameOf(r[nameCol]), from: a, to: b });
    });
    if (!items.length) return empty(ctx);
    // Amounts in several currencies have no scale in common.
    const format = fixFormat(ctx, ctx.attr('format'), table.rows);
    if (format === null) return mixedCurrencies(ctx);
    // Largest first; rows without the value go last.
    const largestFirst = function (key) {
      return function (a, b) {
        const x = key(a);
        const y = key(b);
        return x === y ? 0 : x === null ? 1 : y === null ? -1 : y - x;
      };
    };
    const sort = ctx.attr('sort') || 'none';
    if (sort === 'change') items.sort(largestFirst(function (it) { return it.from === null || it.to === null ? null : it.to - it.from; }));
    else if (sort === 'value') items.sort(largestFirst(function (it) { return it.to; }));
    const shown = items.slice(0, between(ctx, 'limit', DUMBBELL_LIMIT, 1, 40));
    let min = Infinity;
    let max = -Infinity;
    shown.forEach(function (it) {
      [it.from, it.to].forEach(function (v) {
        if (v === null) return;
        if (v < min) min = v;
        if (v > max) max = v;
      });
    });
    // Every row on one scale, from the smallest value shown to the largest.
    const at = function (v) { return (max > min ? (v - min) / (max - min) : 0.5) * 100; };
    const show = function (v, r) { return v === null ? '–' : ctx.format(v, format, r); };

    const wrap = make('div', 'pt-dumbbell');
    // What the two dots are, said once above the rows.
    const key = make('div', 'pt-dumbbell-key');
    key.setAttribute('aria-hidden', 'true');
    [['from', fromLabel], ['to', toLabel]].forEach(function (k) {
      const item = make('span');
      item.appendChild(make('i', 'pt-dumbbell-dot is-' + k[0]));
      item.appendChild(document.createTextNode(k[1]));
      join(key, [item]);
    });
    wrap.appendChild(key);

    const list = make('ul', 'pt-dumbbell-rows');
    shown.forEach(function (it) {
      const li = make('li', 'pt-dumbbell-row');
      li.appendChild(make('span', 'pt-dumbbell-name', it.name));
      const both = it.from !== null && it.to !== null;
      const change = both ? delta(ctx, it.to, it.from, better, format, [it.row], fromLabel, ctx.attr('change')) : null;
      // A row that got worse is drawn in grey, and its change carries the warning sign.
      if (change && change.classList.contains('bad')) li.classList.add('is-worse');
      const track = make('span', 'pt-dumbbell-track');
      track.setAttribute('aria-hidden', 'true');
      if (both) {
        const line = make('i', 'pt-dumbbell-line');
        line.style.left = Math.min(at(it.from), at(it.to)) + '%';
        line.style.width = Math.abs(at(it.to) - at(it.from)) + '%';
        track.appendChild(line);
      }
      [['from', it.from], ['to', it.to]].forEach(function (k) {
        if (k[1] === null) return;
        const dot = make('i', 'pt-dumbbell-dot is-' + k[0]);
        dot.style.left = at(k[1]) + '%';
        track.appendChild(dot);
      });
      li.appendChild(track);
      // Both values in numbers: the dots only place them.
      const figures = make('span', 'pt-dumbbell-figures');
      const before = make('span', 'pt-dumbbell-from');
      before.appendChild(spoken(fromLabel + ' '));
      before.appendChild(document.createTextNode(show(it.from, it.row)));
      const arrow = make('span', 'pt-dumbbell-arrow', '→');
      arrow.setAttribute('aria-hidden', 'true');
      const after = make('span', 'pt-dumbbell-to');
      after.appendChild(spoken(', ' + toLabel + ' '));
      after.appendChild(document.createTextNode(show(it.to, it.row)));
      join(figures, [before, arrow, after, change]);
      join(li, [figures]);
      if (ctx.mark) ctx.mark(li, { label: it.name, column: toCol, row: it.row });
      list.appendChild(li);
    });
    // The two ends of the scale, under the dots: a last row of the same grid, which is not an item.
    const axis = make('li', 'pt-dumbbell-axis');
    axis.setAttribute('aria-hidden', 'true');
    const ends = make('span');
    join(ends, [make('span', '', ctx.format(min, format, table.rows)), make('span', '', ctx.format(max, format, table.rows))]);
    axis.appendChild(ends);
    list.appendChild(axis);
    wrap.appendChild(list);
    ctx.el.appendChild(wrap);
    leftOut(ctx, shown.length, items.length);
    truncatedNote(ctx, table);
  },
});
