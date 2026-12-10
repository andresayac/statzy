import { define, fail } from '../define';
import { delta } from '../shared/compare';
import { addTitle, empty, join, leftOut, make, nameOf, truncatedNote } from '../shared/dom';
import { fixFormat } from '../shared/format';
import { dateLabels, inOrder } from '../shared/rows';
import { SVG, drawSpark } from '../shared/spark';

// ---- pt-metric-list --------------------------------------------------------

const METRIC_LIMIT = 20;

/** "Revenue:money0, Margin:ratio": what each named thing gets, by its name; checked with `check`. */
function byName(ctx, attribute, check) {
  const out = new Map();
  ctx.list(attribute).forEach(function (item) {
    const i = item.lastIndexOf(':');
    if (i <= 0) fail(ctx, 'attr.pair', { attribute: attribute, item: item, example: check.example });
    const value = item.slice(i + 1).trim();
    check(value, item);
    out.set(item.slice(0, i).trim(), value);
  });
  return out;
}

define('pt-metric-list', {
  render: function (ctx) {
    const table = ctx.data();
    const metricCol = ctx.attr('metric');
    const xCol = ctx.attr('x');
    const valueCol = ctx.attr('value');
    const prevCol = ctx.attr('previous');
    const agg = ctx.attr('aggregate') || (xCol ? 'last' : 'sum');
    const formatCheck = function (format) { if (!ctx.isFormat(format)) fail(ctx, 'attr.format', { attribute: 'formats', format: format }); };
    formatCheck.example = 'Revenue:money0, Margin:ratio';
    const betterCheck = function (better, item) { if (['up', 'down', 'none'].indexOf(better) < 0) fail(ctx, 'attr.pair', { attribute: 'better', item: item, example: betterCheck.example }); };
    betterCheck.example = 'Revenue:up, Cost:down';
    const formats = byName(ctx, 'formats', formatCheck);
    const betters = byName(ctx, 'better', betterCheck);
    addTitle(ctx);
    // Each metric's rows, in the order the page names them (only those), or as they come.
    const index = new Map();
    let metrics = [];
    const named = ctx.list('metrics');
    named.forEach(function (name) {
      index.set(name, { name: name, rows: [] });
      metrics.push(index.get(name));
    });
    table.rows.forEach(function (r) {
      const name = nameOf(r[metricCol]);
      let m = index.get(name);
      if (!m) {
        if (named.length) return;
        m = { name: name, rows: [] };
        index.set(name, m);
        metrics.push(m);
      }
      m.rows.push(r);
    });
    metrics = metrics.filter(function (m) { return m.rows.length; });
    if (!metrics.length) return empty(ctx);
    const shown = metrics.slice(0, METRIC_LIMIT);
    const color = ctx.theme.single || ctx.theme.series[0];
    const drawings = [];
    const list = make('ul', 'pt-metrics');
    shown.forEach(function (m) {
      const rows = xCol ? inOrder(ctx, xCol, m.rows) : m.rows;
      const format = fixFormat(ctx, formats.get(m.name), rows);
      const value = ctx.aggregate(rows.map(function (r) { return r[valueCol]; }), agg);
      const covered = agg === 'first' ? rows.slice(0, 1) : agg === 'last' ? rows.slice(-1) : rows;
      const figure = make('span', 'pt-metric-value', format === null ? ctx.t('money.mixed') : ctx.format(value, format, covered));
      // The trend of its points, in the order of x.
      const points = [];
      if (xCol) {
        rows.forEach(function (r, i) {
          const v = ctx.toNumber(r[valueCol]);
          if (v !== null) points.push({ i: i, v: v, row: r });
        });
      }
      const spark = make('span', 'pt-metric-spark');
      if (points.length >= 2 && format !== null) {
        const svg = document.createElementNS(SVG, 'svg');
        svg.setAttribute('height', '28');
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', ctx.t('spark.aria', {
          label: m.name,
          n: ctx.format(points.length, 'int'),
          first: ctx.format(points[0].v, format, [points[0].row]),
          last: ctx.format(points[points.length - 1].v, format, [points[points.length - 1].row]),
        }));
        spark.appendChild(svg);
        drawings.push({ svg: svg, points: points, slots: rows.length });
      }
      // Its change: against the previous period's column, or since its first point.
      let change = null;
      if (format !== null) {
        const better = betters.get(m.name) || 'none';
        if (prevCol) {
          change = delta(ctx, value, ctx.aggregate(rows.map(function (r) { return r[prevCol]; }), agg), better, format, covered, undefined, ctx.attr('change'));
        } else if (points.length >= 2) {
          const first = points[0];
          const dateLabel = dateLabels(ctx, xCol, rows.map(function (r) { return r[xCol]; }));
          const since = ctx.t('spark.since', { from: dateLabel ? dateLabel(first.row[xCol]) : nameOf(first.row[xCol]) });
          change = delta(ctx, points[points.length - 1].v, first.v, better, format, [points[points.length - 1].row], since, ctx.attr('change'));
        }
      }
      const li = join(make('li', 'pt-metric'), [make('span', 'pt-metric-name', m.name), spark, figure, change || make('span', 'pt-delta flat')]);
      if (ctx.mark) ctx.mark(li, { label: m.name, column: valueCol, row: covered[covered.length - 1] });
      list.appendChild(li);
    });
    ctx.el.appendChild(list);
    // Each line drawn at its real width, so it keeps its thickness; again when the block changes width.
    const draw = function () {
      drawings.forEach(function (d) {
        const width = Math.max(40, Math.round(d.svg.getBoundingClientRect().width || 100));
        drawSpark(d.svg, d.points, d.slots, width, 28, color, false);
      });
    };
    draw();
    ctx.onResize(draw);
    leftOut(ctx, shown.length, metrics.length);
    truncatedNote(ctx, table, agg !== 'first' && agg !== 'last');
  },
});
