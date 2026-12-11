import { columnSet, define, fail } from '../define';
import { BAR_LIMIT, baseOption, chartText, describe, legend, longest, pointsOnHover, startChart, widthOf } from '../shared/chart';
import { chartTarget, saidTarget } from '../shared/compare';
import { addTitle, empty, esc, truncatedNote } from '../shared/dom';
import { axisFormat, fixFormat, mixedCurrencies } from '../shared/format';
import { clickOf } from '../shared/interact';
import { eventPlaces, eventsWanted, markEvents } from '../shared/events';
import { dateLabels, inOrder } from '../shared/rows';

/** The chart's width as last drawn, rounded, to tell a real change of room from a tremor. */
function width0(chart) {
  return Math.round(widthOf(chart));
}

define('pt-bar-chart', {
  charts: true,
  render: function (ctx) {
    const table = ctx.data();
    const x = ctx.attr('x');
    const ys = ctx.list('y');
    const labels = ctx.list('labels');
    let format = ctx.attr('format');
    const horizontal = ctx.attr('orientation') === 'horizontal';
    // percent: each category's bars as shares of the category, stacked to 100 %.
    const percent = ctx.bool('percent', false) && ys.length > 1;
    const stacked = ctx.bool('stacked', false) || percent;
    addTitle(ctx);
    // Without a sort, dates and numbers in their order; other categories as the rows come.
    let rows = inOrder(ctx, x, table.rows);
    const sort = ctx.attr('sort');
    if (sort === 'asc' || sort === 'desc') {
      rows.sort(function (a, b) {
        const d = (ctx.toNumber(a[ys[0]]) || 0) - (ctx.toNumber(b[ys[0]]) || 0);
        return sort === 'asc' ? d : -d;
      });
    }
    // Without a limit, a chart of thousands of categories would draw none legibly (and slowly).
    const limit = ctx.number('limit', 0);
    const allCategories = rows.length;
    const limited = limit <= 0 && rows.length > BAR_LIMIT;
    if (limit > 0) rows = rows.slice(0, limit);
    else if (limited) rows = rows.slice(0, BAR_LIMIT);
    if (!rows.length) return empty(ctx);
    format = fixFormat(ctx, format, rows);
    if (format === null) return mixedCurrencies(ctx);
    const chart = startChart(ctx);
    if (!chart) return;
    const c = ctx.theme.color;
    const dateLabel = dateLabels(ctx, x, rows.map(function (r) { return r[x]; }));
    const categories = rows.map(function (r) {
      const v = r[x];
      if (v === null || v === undefined || v === '') return '–';
      return dateLabel ? dateLabel(v) : String(v);
    });
    const showLabels = horizontal && ys.length === 1 && categories.length <= 15;
    const radius = horizontal ? [0, 2, 2, 0] : [2, 2, 0, 0];
    if (percent) {
      // Shares of a whole: a negative part has no meaning there.
      ys.forEach(function (col) {
        if (rows.some(function (r) { return (ctx.toNumber(r[col]) || 0) < 0; })) fail(ctx, 'chart.percentNegative', { column: labels[ys.indexOf(col)] || col });
      });
    }
    const totals = percent
      ? rows.map(function (r) { return ys.reduce(function (acc, col) { return acc + (ctx.toNumber(r[col]) || 0); }, 0); })
      : null;
    // ECharts series, each built here and some given a mark line after.
    const series: any[] = ys.map(function (col, i) {
      const last = i === ys.length - 1;
      return {
        name: chartText(labels[i] || col),
        type: 'bar',
        stack: stacked ? 'total' : undefined,
        barMaxWidth: horizontal ? 22 : 28,
        barGap: '12%',
        barCategoryGap: '38%',
        data: rows.map(function (r, ri) {
          const v = ctx.toNumber(r[col]);
          return totals ? (totals[ri] ? (v || 0) / totals[ri] : null) : v;
        }),
        itemStyle: {
          borderRadius: stacked && !last ? 0 : radius,
          borderColor: stacked ? c.surface : undefined,
          borderWidth: stacked ? 1 : 0,
        },
        label: showLabels
          ? { show: true, position: 'right', color: c.ink, fontSize: 11, formatter: function (p) { return ctx.format(p.value, format); } }
          : { show: false },
        emphasis: { focus: 'series' },
      };
    });
    const option = baseOption(ctx);
    if (series.length === 1) option.color = [ctx.theme.single || ctx.theme.series[0]];
    const valueAxis: any = {
      type: 'value',
      max: percent ? 1 : undefined,
      axisLabel: { formatter: percent ? function (v) { return ctx.format(v, 'ratio'); } : axisFormat(ctx, format), color: c.muted, hideOverlap: true },
      splitLine: { lineStyle: { color: c.line } },
    };
    const categoryAxis = {
      type: 'category',
      data: categories.map(chartText),
      inverse: horizontal,
      axisLine: { lineStyle: { color: c.line } },
      axisTick: { show: false },
      axisLabel: categoryLabels(),
    };
    /**
     * Names under (or beside) the bars, fitted to the room there is. Across: a column of a third of the
     * width (80 to 180 px). Upright: every name in its band, cut to fit; long names in narrow bands
     * slant instead, so each bar keeps a readable name.
     */
    function categoryLabels() {
      const width = widthOf(chart);
      if (horizontal) return { color: c.muted, hideOverlap: true, width: Math.round(Math.max(80, Math.min(180, width * 0.32))), overflow: 'truncate' };
      const band = (width - 56) / Math.max(1, categories.length);
      const chars = longest(categories);
      if (band >= chars * 6.5 + 8) return { color: c.muted, interval: 0 };
      // Cut to the band while about ten letters still show; shorter than that, slanted names read better.
      if ((band - 6) / 6.5 >= Math.min(chars, 10)) return { color: c.muted, interval: 0, width: band - 6, overflow: 'truncate' };
      return { color: c.muted, interval: 0, rotate: 35, width: 110, overflow: 'truncate', hideOverlap: true };
    }
    // Fewer ticks on a narrow value axis, so its labels keep even gaps.
    valueAxis.splitNumber = widthOf(chart) < 360 ? 3 : undefined;
    // target="…": a line across the bars at a goal or a limit (not over shares of 100 %).
    if (!percent && series.length) {
      const reached = stacked
        ? rows.map(function (_, ri) { return series.reduce(function (acc, s) { return acc + Math.max(0, s.data[ri] || 0); }, 0); })
        : [].concat(...series.map(function (s) { return s.data; }));
      const mark = chartTarget(ctx, valueAxis, format, horizontal, reached);
      if (mark) series[0].markLine = mark;
    }
    option.xAxis = horizontal ? valueAxis : categoryAxis;
    option.yAxis = horizontal ? categoryAxis : valueAxis;
    option.series = series;
    option.tooltip.trigger = 'axis';
    option.tooltip.axisPointer = { type: 'shadow', shadowStyle: { color: c.line, opacity: 0.35 } };
    option.tooltip.valueFormatter = function (v) { return ctx.format(v, format); };
    if (percent) {
      // Each share with the amount it stands for.
      option.tooltip.valueFormatter = undefined;
      option.tooltip.formatter = function (ps) {
        const i = ps[0].dataIndex;
        return esc(categories[i]) + ps.map(function (p) {
          const raw = rows[i][ys[p.seriesIndex]];
          return '<br>' + p.marker + esc(p.seriesName) + ': ' + esc(ctx.format(p.value, 'ratio')) + ' · ' + esc(ctx.format(raw, format, rows[i]));
        }).join('');
      };
    }
    if (series.length > 1) {
      option.legend = legend(ctx);
      option.grid.top = 36;
    }
    // Values at the bars' ends: room for the longest one.
    if (showLabels) {
      const widest = longest(series[0].data.map(function (v) { return v === null || v === undefined ? '' : ctx.format(v, format); }));
      option.grid.right = Math.min(140, Math.max(40, widest * 6.5 + 12));
    }
    // Slanted names reach left of the first bar: room for them there.
    if (!horizontal && categoryAxis.axisLabel.rotate) option.grid.left = 64;
    // events="on": the team's events on the bars of their days, when the bars are dates in order.
    markEvents(ctx, chart, option, eventPlaces(ctx, x, rows.map(function (r) { return r[x]; }), eventsWanted(ctx)), horizontal);
    chart.setOption(option);
    // The names fit the room again when the block changes width.
    let labelsFor = width0(chart);
    ctx.onResize(function () {
      const now = width0(chart);
      if (Math.abs(now - labelsFor) < 24) return;
      labelsFor = now;
      const axis = { axisLabel: categoryLabels() };
      const grid = horizontal ? {} : { left: axis.axisLabel.rotate ? 64 : 4 };
      chart.setOption(horizontal ? { yAxis: axis, xAxis: { splitNumber: now < 360 ? 3 : undefined } } : { xAxis: axis, yAxis: { splitNumber: now < 360 ? 3 : undefined }, grid: grid });
    });
    describe(ctx, chart, 'chart.bar', categories, ys.map(function (col, i) { return { name: labels[i] || col, data: series[i].data }; }), percent ? 'ratio' : format);
    if (!percent) saidTarget(ctx, chart, format);
    const clickBar = clickOf(ctx, columnSet(table));
    if (clickBar) {
      chart.on('click', function (p) {
        if (p && rows[p.dataIndex]) clickBar(rows[p.dataIndex]);
      });
    }
    pointsOnHover(ctx, chart, horizontal ? 'y' : 'x', function (i) {
      return rows[i] ? { label: categories[i], column: ys.join(','), row: rows[i] } : null;
    });
    if (limited) {
      const more = document.createElement('div');
      more.className = 'pt-chart-note';
      more.textContent = ctx.t('chart.limited', { n: ctx.format(rows.length, 'int'), total: ctx.format(allCategories, 'int') });
      ctx.el.appendChild(more);
    }
    truncatedNote(ctx, table);
    return function () { chart.dispose(); };
  },
});
