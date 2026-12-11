import { define } from '../define';
import { baseOption, chartText, dataView, itemsOnHover, startChart } from '../shared/chart';
import { scaleOf, shadeScale, textOn } from '../shared/colour';
import { addTitle, empty, esc, nameOf, note, said, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';
import { dateLabels, inOrder } from '../shared/rows';

/** The colour a value gets on a scale (as the chart's shades interpolate it), as #rrggbb; null when a colour is not #rrggbb. */
function colorOn(scale, v) {
  const rgb = scale.colors.map(function (col) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(col).trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  });
  if (rgb.some(function (x) { return x === null; })) return null;
  const t = Math.min(1, Math.max(0, shareOf(v, scale.min, scale.max))) * (rgb.length - 1);
  const i = Math.min(rgb.length - 2, Math.floor(t));
  const f = t - i;
  const mix = rgb[i].map(function (a, k) { return Math.round(a + (rgb[i + 1][k] - a) * f); });
  return '#' + mix.map(function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
}

/** The share of the way from min to max, 0 to 1. */
function shareOf(v, min, max) {
  return max > min ? (v - min) / (max - min) : 0.5;
}

// ---- pt-heatmap ------------------------------------------------------------

const HEAT_X = 60;

const HEAT_Y = 40;

/** Up to this many cells say their value in the cell; more would be unreadable. */
const HEAT_LABELS = 160;

define('pt-heatmap', {
  charts: true,
  render: function (ctx) {
    const table = ctx.data();
    const x = ctx.attr('x');
    const y = ctx.attr('y');
    const valueCol = ctx.attr('value');
    const agg = ctx.attr('aggregate') || 'sum';
    let format = ctx.attr('format');
    addTitle(ctx);
    if (!table.rows.length) return empty(ctx);
    format = fixFormat(ctx, format, table.rows);
    if (format === null) return mixedCurrencies(ctx);
    const keysOf = function (col) {
      const out = [];
      const seen = new Set();
      inOrder(ctx, col, table.rows).forEach(function (r) {
        const k = nameOf(r[col]);
        if (!seen.has(k)) {
          seen.add(k);
          out.push(k);
        }
      });
      return out;
    };
    const xsAll = keysOf(x);
    const ysAll = keysOf(y);
    const xs = xsAll.slice(0, ctx.number('max-x', HEAT_X));
    const ys = ysAll.slice(0, ctx.number('max-y', HEAT_Y));
    const xi = new Map(xs.map(function (k, i) { return [k, i]; }));
    const yi = new Map(ys.map(function (k, i) { return [k, i]; }));
    const cells = new Map();
    table.rows.forEach(function (r) {
      const a = xi.get(nameOf(r[x]));
      const b = yi.get(nameOf(r[y]));
      if (a === undefined || b === undefined) return;
      const key = a + ',' + b;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(r);
    });
    const data = [];
    let low = Infinity;
    let high = -Infinity;
    cells.forEach(function (rows, key) {
      const v = ctx.toNumber(ctx.aggregate(rows.map(function (r) { return r[valueCol]; }), agg));
      if (v === null) return;
      const at = key.split(',');
      data.push({ value: [Number(at[0]), Number(at[1]), v], rows: rows });
      if (v < low) low = v;
      if (v > high) high = v;
    });
    if (!data.length) return empty(ctx);
    const c = ctx.theme.color;
    const withLabels = data.length <= HEAT_LABELS;
    const scale = scaleOf(ctx, low, high);
    data.forEach(function (d) {
      // Each number in the colour that reads best on its own cell.
      const fill = colorOn(scale, d.value[2]);
      d.label = { color: fill ? textOn(fill) : c.ink };
    });
    const xLabel = dateLabels(ctx, x, xs);
    const yLabel = dateLabels(ctx, y, ys);
    const showX = function (k) { return xLabel && k !== '–' ? xLabel(k) : k; };
    const showY = function (k) { return yLabel && k !== '–' ? yLabel(k) : k; };
    const n = ctx.number('height', 0);
    const chart = startChart(ctx);
    if (!chart) return;
    // Without a height, rows of about 26 pixels.
    if (!n) chart.getDom().style.height = Math.max(200, ys.length * 26 + 90) + 'px';
    chart.resize();
    const category = function (list, show) {
      return {
        type: 'category',
        data: list.map(function (k) { return chartText(show(k)); }),
        splitArea: { show: false },
        axisLine: { lineStyle: { color: c.line } },
        axisTick: { show: false },
        axisLabel: { color: c.muted, hideOverlap: true },
      };
    };
    const option = baseOption(ctx);
    option.xAxis = category(xs, showX);
    option.yAxis = category(ys, showY);
    option.yAxis.inverse = true;
    option.grid.bottom = 44;
    option.visualMap = shadeScale(ctx, low, high, format);
    option.series = [
      {
        type: 'heatmap',
        data: data,
        label: { show: withLabels, fontSize: 11, formatter: function (p) { return ctx.format(p.value[2], format); } },
        itemStyle: { borderColor: c.surface, borderWidth: 2, borderRadius: 2 },
        emphasis: { itemStyle: { borderColor: c.ink, borderWidth: 1 } },
      },
    ];
    option.tooltip.trigger = 'item';
    option.tooltip.formatter = function (p) {
      return esc(showY(ys[p.value[1]])) + ' · ' + esc(showX(xs[p.value[0]])) + '<br><strong>' + esc(ctx.format(p.value[2], format, p.data.rows)) + '</strong>';
    };
    chart.setOption(option);
    itemsOnHover(ctx, chart, function (p) {
      const rows = p.data.rows || [];
      return rows.length ? { label: showY(ys[p.value[1]]) + ' · ' + showX(xs[p.value[0]]), column: valueCol, row: rows[0] } : null;
    });
    const top = data.reduce(function (a, b) { return b.value[2] > a.value[2] ? b : a; });
    const title = ctx.attr('title');
    said(chart, ctx.t('chart.heatmap') + (title ? ': ' + title : '') + '. ' + ctx.t('heatmap.aria', {
      x: ctx.format(xs.length, 'int'),
      y: ctx.format(ys.length, 'int'),
      low: ctx.format(low, format),
      high: ctx.format(high, format),
      at: showY(ys[top.value[1]]) + ' · ' + showX(xs[top.value[0]]),
    }) + '.');
    // Each cell, row by row, as a table and one by one with the arrow keys.
    const order = data.map(function (_, i) { return i; }).sort(function (a, b) { return data[a].value[1] - data[b].value[1] || data[a].value[0] - data[b].value[0]; });
    dataView(
      ctx,
      chart,
      order.map(function (i) { return showY(ys[data[i].value[1]]) + ' · ' + showX(xs[data[i].value[0]]); }),
      [{ name: ctx.attr('label') || valueCol, data: order.map(function (i) { return data[i].value[2]; }) }],
      format,
      function (i) { return { seriesIndex: 0, dataIndex: order[i] }; },
    );
    if (xs.length < xsAll.length || ys.length < ysAll.length) {
      note(ctx, ctx.t('heatmap.limited', { x: ctx.format(xs.length, 'int'), xs: ctx.format(xsAll.length, 'int'), y: ctx.format(ys.length, 'int'), ys: ctx.format(ysAll.length, 'int') }));
    }
    truncatedNote(ctx, table, true);
    return function () { chart.dispose(); };
  },
});
