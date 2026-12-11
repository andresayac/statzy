import { define, fail } from '../define';
import { MAX_LINES, baseOption, chartText, dataView, itemsOnHover, legend, startChart } from '../shared/chart';
import { addTitle, empty, esc, nameOf, note, said, truncatedNote } from '../shared/dom';
import { axisFormat, fixFormat, mixedCurrencies } from '../shared/format';
import { quantile } from '../shared/rows';

// ---- pt-scatter ------------------------------------------------------------

const SCATTER_LIMIT = 3000;

define('pt-scatter', {
  charts: true,
  render: function (ctx) {
    const table = ctx.data();
    const x = ctx.attr('x');
    const y = ctx.attr('y');
    const labelCol = ctx.attr('label');
    const split = ctx.attr('series');
    const sizeCol = ctx.attr('size');
    let format = ctx.attr('format');
    let xFormat = ctx.attr('x-format') || format;
    addTitle(ctx);
    let rows = table.rows.filter(function (r) { return ctx.toNumber(r[x]) !== null && ctx.toNumber(r[y]) !== null; });
    if (!rows.length) return empty(ctx);
    // Past a few thousand points a cloud reads the same and only weighs on the page: the first ones, said.
    const allPoints = rows.length;
    if (rows.length > SCATTER_LIMIT) rows = rows.slice(0, SCATTER_LIMIT);
    format = fixFormat(ctx, format, rows);
    xFormat = fixFormat(ctx, xFormat, rows);
    if (format === null || xFormat === null) return mixedCurrencies(ctx);
    let maxSize = 0;
    if (sizeCol) rows.forEach(function (r) { maxSize = Math.max(maxSize, Math.abs(ctx.toNumber(r[sizeCol]) || 0)); });
    // Groups by the series column, the largest first; past eight, the rest together.
    const groups = new Map();
    rows.forEach(function (r) {
      const k = split ? nameOf(r[split]) : '';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    });
    const names = Array.from(groups.keys()).sort(function (a, b) { return groups.get(b).length - groups.get(a).length; });
    const kept = names.length > MAX_LINES ? names.slice(0, MAX_LINES - 1) : names;
    const series = kept.map(function (k) { return { name: k, rows: groups.get(k) }; });
    if (names.length > kept.length) {
      series.push({ name: ctx.t('chart.other'), rows: names.slice(kept.length).reduce(function (acc, k) { return acc.concat(groups.get(k)); }, []) });
    }
    const chart = startChart(ctx, 320);
    if (!chart) return;
    const c = ctx.theme.color;
    const option = baseOption(ctx);
    if (series.length === 1) option.color = [ctx.theme.single || ctx.theme.series[0]];
    const axis = function (fmt, name) {
      return {
        type: 'value',
        scale: true,
        name: name,
        nameTextStyle: { color: c.muted, fontSize: 12 },
        axisLabel: { formatter: axisFormat(ctx, fmt), color: c.muted, hideOverlap: true },
        axisLine: { lineStyle: { color: c.line } },
        splitLine: { lineStyle: { color: c.line } },
      };
    };
    option.xAxis = axis(xFormat, ctx.attr('x-label') || x);
    option.xAxis.nameLocation = 'middle';
    option.xAxis.nameGap = 28;
    option.yAxis = axis(format, ctx.attr('y-label') || y);
    option.yAxis.nameGap = 10;
    option.grid.bottom = 28;
    option.grid.right = 32;
    // The legend first, the axis name under it.
    option.grid.top = series.length > 1 ? 60 : 32;
    option.series = series.map(function (s) {
      return {
        name: chartText(s.name || y),
        type: 'scatter',
        data: s.rows.map(function (r) { return { value: [ctx.toNumber(r[x]), ctx.toNumber(r[y])], row: r }; }),
        symbolSize: function (_, p) {
          if (!sizeCol || !maxSize) return 9;
          const v = Math.abs(ctx.toNumber(p.data.row[sizeCol]) || 0);
          return 6 + Math.sqrt(v / maxSize) * 30;
        },
        itemStyle: { opacity: 0.78, borderColor: c.surface, borderWidth: 1 },
        emphasis: { focus: 'series' },
      };
    });
    if (series.length > 1) option.legend = legend(ctx);
    // x-line and y-line: a line across at a value, at the median or at the mean, to split the points in four.
    const cuts = [];
    const cut = function (attribute, column, label) {
      const asked = (ctx.attr(attribute) || '').trim();
      if (!asked) return;
      const values = rows.map(function (r) { return ctx.toNumber(r[column]); }).sort(function (a, b) { return a - b; });
      const value = asked === 'median' ? quantile(values, 0.5)
        : asked === 'mean' ? values.reduce(function (a, b) { return a + b; }, 0) / values.length
        : ctx.toNumber(asked);
      if (value === null) fail(ctx, 'scatter.line', { attribute: attribute, value: asked });
      const word = asked === 'median' ? ctx.t('box.median') + ' ' : asked === 'mean' ? ctx.t('scatter.mean') + ' ' : '';
      const text = word + ctx.format(value, column === x ? xFormat : format);
      const at: any = {};
      at[column === x ? 'xAxis' : 'yAxis'] = value;
      at.label = { formatter: chartText(text), position: column === x ? 'end' : 'insideEndTop' };
      cuts.push({ mark: at, said: ctx.t('scatter.cut', { name: label, value: text }) });
    };
    cut('x-line', x, ctx.attr('x-label') || x);
    cut('y-line', y, ctx.attr('y-label') || y);
    if (cuts.length) {
      option.series[0].markLine = {
        silent: true,
        symbol: 'none',
        lineStyle: { color: c.muted, type: 'dashed', width: 1 },
        label: { color: c.muted, fontSize: 11, position: 'end' },
        data: cuts.map(function (k) { return k.mark; }),
      };
    }
    option.tooltip.trigger = 'item';
    option.tooltip.formatter = function (p) {
      const r = p.data.row;
      const lines = [];
      if (labelCol) lines.push('<strong>' + esc(nameOf(r[labelCol])) + '</strong>');
      if (split) lines.push(esc(nameOf(r[split])));
      lines.push(esc((ctx.attr('x-label') || x) + ': ' + ctx.format(r[x], xFormat, r)));
      lines.push(esc((ctx.attr('y-label') || y) + ': ' + ctx.format(r[y], format, r)));
      if (sizeCol) lines.push(esc((ctx.attr('size-label') || sizeCol) + ': ' + ctx.format(r[sizeCol], ctx.attr('size-format'), r)));
      return lines.join('<br>');
    };
    chart.setOption(option);
    itemsOnHover(ctx, chart, function (p) {
      const r = p.data.row;
      return r ? { label: labelCol ? nameOf(r[labelCol]) : (ctx.attr('y-label') || y) + ' · ' + ctx.format(r[x], xFormat, r), column: y, row: r } : null;
    });
    const title = ctx.attr('title');
    said(chart, ctx.t('chart.scatter') + (title ? ': ' + title : '') + '. ' + ctx.t('scatter.aria', {
      n: ctx.format(rows.length, 'int'),
      x: ctx.attr('x-label') || x,
      y: ctx.attr('y-label') || y,
    }) + cuts.map(function (k) { return '; ' + k.said; }).join('') + '.');
    // Each point, group by group, as a table and one by one with the arrow keys.
    const points = [];
    series.forEach(function (s, si) {
      s.rows.forEach(function (r, di) {
        const name = labelCol ? nameOf(r[labelCol]) : ctx.format(r[x], xFormat, r);
        points.push({ name: split ? s.name + ' · ' + name : name, row: r, at: { seriesIndex: si, dataIndex: di } });
      });
    });
    const column = function (col, label, fmt) { return { name: label, data: points.map(function (p) { return ctx.toNumber(p.row[col]); }), format: fmt }; };
    dataView(
      ctx,
      chart,
      points.map(function (p) { return p.name; }),
      [column(x, ctx.attr('x-label') || x, xFormat), column(y, ctx.attr('y-label') || y, format)].concat(sizeCol ? [column(sizeCol, ctx.attr('size-label') || sizeCol, ctx.attr('size-format'))] : []),
      format,
      function (i) { return points[i].at; },
    );
    if (allPoints > rows.length) note(ctx, ctx.t('scatter.limited', { n: ctx.format(rows.length, 'int'), total: ctx.format(allPoints, 'int') }));
    truncatedNote(ctx, table);
    return function () { chart.dispose(); };
  },
});
