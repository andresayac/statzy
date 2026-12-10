import { define } from '../define';
import { delta } from '../shared/compare';
import { truncatedNote } from '../shared/dom';
import { fitFigure } from '../shared/figure';
import { currenciesOf } from '../shared/format';
import { dateLabels, inOrder } from '../shared/rows';
import { SVG, drawSpark } from '../shared/spark';

define('pt-sparkline', {
  render: function (ctx) {
    const table = ctx.data();
    const x = ctx.attr('x');
    const y = ctx.attr('y');
    const agg = ctx.attr('aggregate') || 'last';
    const format = ctx.attr('format');
    const rows = inOrder(ctx, x, table.rows);
    const points = [];
    rows.forEach(function (r, i) {
      const v = ctx.toNumber(r[y]);
      if (v !== null) points.push({ i: i, v: v, row: r });
    });
    const value = ctx.aggregate(rows.map(function (r) { return r[y]; }), agg);
    const covered = agg === 'first' ? rows.slice(0, 1) : agg === 'last' ? rows.slice(-1) : rows;
    const card = document.createElement('div');
    card.className = 'kpi pt-spark';
    const label = document.createElement('span');
    label.className = 'kpi-label';
    label.textContent = ctx.attr('label') || '';
    const number = document.createElement('span');
    number.className = 'kpi-value';
    number.textContent = ctx.format(value, format, covered);
    card.appendChild(label);
    card.appendChild(number);
    // A trend of amounts in several currencies means nothing: the figure says so and no line is drawn.
    const mixed = currenciesOf(ctx, format, rows).length > 1;
    let svg = null;
    if (points.length >= 2 && !mixed) {
      const first = points[0];
      const last = points[points.length - 1];
      const dateLabel = dateLabels(ctx, x, rows.map(function (r) { return r[x]; }));
      const from = first.row[x] === null || first.row[x] === undefined ? '–' : dateLabel ? dateLabel(first.row[x]) : String(first.row[x]);
      const since = ctx.t('spark.since', { from: from });
      const d = delta(ctx, last.v, first.v, ctx.attr('better') || 'none', format, [last.row], since, ctx.attr('change'));
      if (d) {
        const compare = document.createElement('span');
        compare.className = 'kpi-compare';
        compare.appendChild(d);
        const vs = document.createElement('span');
        vs.textContent = ' ' + since;
        // The change already says it in words.
        vs.setAttribute('aria-hidden', 'true');
        compare.appendChild(vs);
        card.appendChild(compare);
      }
      svg = document.createElementNS(SVG, 'svg');
      svg.setAttribute('class', 'pt-spark-line');
      const height = Math.max(20, Math.min(ctx.number('height', 40), 160));
      svg.setAttribute('height', String(height));
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', ctx.t('spark.aria', {
        label: ctx.attr('label') || y,
        n: ctx.format(points.length, 'int'),
        first: ctx.format(first.v, format, [first.row]),
        last: ctx.format(last.v, format, [last.row]),
      }));
      card.appendChild(svg);
      const color = ctx.theme.single || ctx.theme.series[0];
      const area = ctx.bool('area', false);
      const draw = function () {
        // Drawn at its real width, so the line keeps its thickness and the last point stays round.
        const width = Math.max(40, Math.round(svg.getBoundingClientRect().width || card.clientWidth || 160));
        drawSpark(svg, points, rows.length, width, height, color, area);
      };
      ctx.onResize(draw);
      // Drawn once the card is on the page, where it has a width.
      ctx.el.appendChild(card);
      draw();
    } else {
      ctx.el.appendChild(card);
    }
    if (!mixed) fitFigure(ctx, number, value, format, covered);
    // A sum or an average over a cut-off data source, or a trend of part of it, is not the whole.
    const cut = truncatedNote(ctx, table, agg !== 'first' && agg !== 'last', 'span');
    if (cut) card.appendChild(cut);
    if (ctx.mark && covered.length) ctx.mark(card, { label: ctx.attr('label') || y, column: y, row: covered[covered.length - 1] });
  },
});
