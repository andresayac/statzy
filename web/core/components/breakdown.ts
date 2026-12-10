import { define, fail } from '../define';
import { seriesColors } from '../shared/colour';
import { addTitle, between, empty, join, make, nameOf, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';
import { keepLargest } from '../shared/rows';
import { SVG } from '../shared/spark';

// ---- pt-breakdown ----------------------------------------------------------

/** Parts a whole is split in unless the page says: more than a few and the smallest cannot be told apart. */
const BREAKDOWN_LIMIT = 6;

/** Whole numbers that add up to `total`, each as near its share as it can be (the largest remainders first). */
function wholeShares(values, total) {
  const sum = values.reduce(function (a, b) { return a + b; }, 0);
  const exact = values.map(function (v) { return sum > 0 ? (v / sum) * total : 0; });
  const whole = exact.map(Math.floor);
  const left = total - whole.reduce(function (a, b) { return a + b; }, 0);
  exact
    .map(function (e, i) { return { i: i, rest: e - whole[i] }; })
    .sort(function (a, b) { return b.rest - a.rest || a.i - b.i; })
    .slice(0, left)
    .forEach(function (e) { whole[e.i]++; });
  return whole;
}

/** A ring split in arcs, one per part, starting at the top. */
function ringOf(parts, total, colors) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('class', 'pt-breakdown-ring');
  svg.setAttribute('aria-hidden', 'true');
  const r = 50;
  const around = 2 * Math.PI * r;
  // A sliver of the ground between two arcs tells them apart without a line.
  const gap = parts.length > 1 ? 1.5 : 0;
  let at = 0;
  parts.forEach(function (p, i) {
    const length = (p.value / total) * around;
    const drawn = Math.max(0.5, length - gap);
    const arc = document.createElementNS(SVG, 'circle');
    arc.setAttribute('cx', '60');
    arc.setAttribute('cy', '60');
    arc.setAttribute('r', String(r));
    arc.setAttribute('fill', 'none');
    arc.setAttribute('stroke-width', '16');
    arc.setAttribute('style', 'stroke: ' + colors[i]);
    arc.setAttribute('stroke-dasharray', drawn.toFixed(2) + ' ' + (around - drawn).toFixed(2));
    arc.setAttribute('stroke-dashoffset', (-at).toFixed(2));
    arc.setAttribute('transform', 'rotate(-90 60 60)');
    svg.appendChild(arc);
    at += length;
  });
  return svg;
}

define('pt-breakdown', {
  render: function (ctx) {
    const table = ctx.data();
    const groupCol = ctx.attr('group');
    const valueCol = ctx.attr('value');
    const shape = ctx.attr('shape') || 'bar';
    addTitle(ctx);
    // Rows of the same part are added up.
    const index = new Map();
    let parts = [];
    table.rows.forEach(function (r) {
      const v = ctx.toNumber(r[valueCol]);
      if (v === null) return;
      const key = nameOf(r[groupCol]);
      let part = index.get(key);
      if (!part) {
        part = { name: key, value: 0, rows: [] };
        index.set(key, part);
        parts.push(part);
      }
      part.value += v;
      part.rows.push(r);
    });
    if (!parts.length) return empty(ctx);
    const format = fixFormat(ctx, ctx.attr('format'), table.rows);
    if (format === null) return mixedCurrencies(ctx);
    // A part below zero takes from the whole instead of being a piece of it.
    if (parts.some(function (p) { return p.value < 0; })) fail(ctx, 'breakdown.negative', { column: valueCol });
    parts = parts.filter(function (p) { return p.value > 0; });
    const total = parts.reduce(function (sum, p) { return sum + p.value; }, 0);
    if (!(total > 0)) return empty(ctx);
    if ((ctx.attr('sort') || 'desc') === 'desc') parts.sort(function (a, b) { return b.value - a.value; });
    parts = keepLargest(ctx, parts, between(ctx, 'limit', BREAKDOWN_LIMIT, 2, 8));
    const palette = seriesColors(ctx, parts.length, false);
    // What is left over is not one more category: it is drawn in grey.
    const colors = parts.map(function (p, i) { return p.other ? 'var(--neutral)' : palette[i]; });
    const shareOfTotal = function (p) { return ctx.format(p.value / total, 'ratio'); };
    const totalText = ctx.format(total, format, table.rows);
    const label = ctx.attr('total-label') || ctx.t('breakdown.total');

    const wrap = make('div', 'pt-breakdown is-' + (shape === 'donut' || shape === 'waffle' ? shape : 'bar'));
    const head = make('div', 'pt-breakdown-total');
    join(head, [make('span', 'pt-breakdown-figure', totalText), make('span', 'pt-breakdown-label', label)]);
    const title = ctx.attr('title');
    const drawing = make('div', 'pt-breakdown-drawing');
    // The drawing is one image; the list beside it has every number.
    drawing.setAttribute('role', 'img');
    drawing.setAttribute('aria-label', ctx.t('chart.breakdown') + (title ? ': ' + title : '') + '. ' + ctx.t('chart.largest', {
      n: parts.length,
      list: parts.slice(0, 3).map(function (p) { return p.name + ' ' + shareOfTotal(p); }).join(', '),
    }) + '.');
    const tip = function (p) { return p.name + ': ' + ctx.format(p.value, format, p.rows || table.rows) + ' · ' + shareOfTotal(p); };
    if (shape === 'donut') {
      drawing.classList.add('pt-breakdown-donut');
      drawing.appendChild(ringOf(parts, total, colors));
      // The total in the middle of the ring, short when it is long ($1.2M): the full figure is in its title.
      const center = make('div', 'pt-breakdown-center');
      const figure = make('span', 'pt-breakdown-figure', totalText.length > 9 && ctx.compact ? ctx.compact(total, format, table.rows) : totalText);
      figure.title = totalText;
      join(center, [figure, make('span', 'pt-breakdown-label', label)]);
      drawing.appendChild(center);
    } else if (shape === 'waffle') {
      drawing.classList.add('pt-breakdown-waffle');
      // A hundred squares, each 1 % of the whole.
      wholeShares(parts.map(function (p) { return p.value; }), 100).forEach(function (n, i) {
        for (let k = 0; k < n; k++) {
          const cell = make('span');
          cell.setAttribute('style', 'background: ' + colors[i]);
          cell.title = tip(parts[i]);
          drawing.appendChild(cell);
        }
      });
    } else {
      drawing.classList.add('pt-breakdown-bar');
      parts.forEach(function (p, i) {
        const segment = make('span');
        segment.setAttribute('style', 'flex: ' + (p.value / total).toFixed(5) + ' 1 0%; background: ' + colors[i]);
        segment.title = tip(p);
        drawing.appendChild(segment);
      });
    }

    const legend = make('ul', 'pt-breakdown-legend');
    parts.forEach(function (p, i) {
      const li = make('li', 'pt-breakdown-part');
      const key = make('span', 'pt-breakdown-key');
      key.setAttribute('aria-hidden', 'true');
      key.setAttribute('style', 'background: ' + colors[i]);
      join(li, [
        key,
        make('span', 'pt-breakdown-name', p.name),
        make('span', 'pt-breakdown-value', ctx.format(p.value, format, p.rows || table.rows)),
        make('span', 'pt-breakdown-share', shareOfTotal(p)),
      ]);
      if (ctx.mark && !p.other) ctx.mark(li, { label: p.name, column: valueCol, row: p.rows[0] });
      legend.appendChild(li);
    });

    if (shape === 'donut') {
      wrap.appendChild(drawing);
      wrap.appendChild(legend);
    } else if (shape === 'waffle') {
      const side = make('div', 'pt-breakdown-side');
      side.appendChild(head);
      side.appendChild(legend);
      wrap.appendChild(drawing);
      wrap.appendChild(side);
    } else {
      wrap.appendChild(head);
      wrap.appendChild(drawing);
      wrap.appendChild(legend);
    }
    ctx.el.appendChild(wrap);
    truncatedNote(ctx, table, true);
  },
});
