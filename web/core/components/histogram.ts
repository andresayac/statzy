import { define, fail } from '../define';
import { baseOption, chartText, dataView, startChart } from '../shared/chart';
import { addTitle, empty, esc, make, said, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';
import { niceStep, quantile } from '../shared/rows';

// ---- pt-histogram ----------------------------------------------------------

define('pt-histogram', {
  charts: true,
  render: function (ctx) {
    const table = ctx.data();
    const col = ctx.attr('value');
    let format = ctx.attr('format');
    addTitle(ctx);
    const values = [];
    table.rows.forEach(function (r) {
      const v = ctx.toNumber(r[col]);
      if (v !== null) values.push(v);
    });
    if (!values.length) return empty(ctx);
    // Amounts in several currencies have no common scale to count them on.
    format = fixFormat(ctx, format, table.rows);
    if (format === null) return mixedCurrencies(ctx);
    const min = Math.min.apply(null, values);
    const max = Math.max.apply(null, values);
    // As many ranges as asked; else by the number of values (Sturges), from 5 to 30.
    const asked = Math.min(60, Math.max(0, Math.round(ctx.number('bins', 0))));
    const wanted = asked || Math.min(30, Math.max(5, Math.ceil(Math.log2(values.length) + 1)));
    const width = max > min ? niceStep((max - min) / wanted) : 1;
    const start = max > min ? Math.floor(min / width) * width : min;
    const count = max > min ? Math.max(1, Math.ceil((max - start) / width + 1e-9)) : 1;
    const counts = new Array(count).fill(0);
    values.forEach(function (v) {
      const i = max > min ? Math.min(count - 1, Math.floor((v - start) / width + 1e-9)) : 0;
      counts[i]++;
    });
    const edges = counts.map(function (_, i) { return [start + i * width, start + (i + 1) * width]; });
    const labels = edges.map(function (e) { return max > min ? ctx.t('histogram.range', { from: ctx.format(e[0], format), to: ctx.format(e[1], format) }) : ctx.format(min, format); });
    // Where a value falls on the axis of ranges: range i is centred on i and covers its width.
    const position = function (v) { return max > min ? (v - start) / width - 0.5 : 0; };
    // marks="median, p95": lines at those points of the values.
    const sorted = values.slice().sort(function (a, b) { return a - b; });
    const marks: { text: string; value: any; at: number; limit?: boolean; raised?: boolean }[] = ctx.list('marks').map(function (item) {
      const m = /^p(\d{1,2}(?:\.\d+)?)$/i.exec(item);
      const value = item === 'median' ? quantile(sorted, 0.5)
        : item === 'mean' ? sorted.reduce(function (a, b) { return a + b; }, 0) / sorted.length
        : m ? quantile(sorted, Number(m[1]) / 100) : null;
      if (value === null) fail(ctx, 'histogram.mark', { item: item });
      const word = item === 'median' ? ctx.t('box.median') : item === 'mean' ? ctx.t('scatter.mean') : item.toLowerCase();
      return { text: word + ' ' + ctx.format(value, format), value: value, at: position(value) };
    });
    // limit="500": the ranges past it marked, and the share of rows past it said above the chart.
    const limit = ctx.number('limit', NaN);
    const under = ctx.attr('better') === 'up';
    let pastRange: (i: number) => boolean = function () { return false; };
    if (Number.isFinite(limit)) {
      const past = values.filter(function (v) { return under ? v < limit : v > limit; }).length;
      pastRange = function (i) { return under ? edges[i][1] <= limit : edges[i][0] >= limit; };
      const share = ctx.format(past / values.length, 'ratio');
      const says = make('p', 'pt-histogram-says' + (past ? ' bad' : ''), (past ? '⚠︎ ' : '') + ctx.t(under ? 'histogram.under' : 'histogram.over', { share: share, n: ctx.format(past, 'int'), limit: ctx.format(limit, format) }));
      ctx.el.appendChild(says);
      marks.push({ text: (ctx.attr('limit-label') || ctx.t('chart.limit')) + ' ' + ctx.format(limit, format), value: limit, at: position(limit), limit: true });
    }
    // A label whose line is within two ranges of the one before it goes up a line, so the two do not overlap.
    marks
      .slice()
      .sort(function (a, b) { return a.at - b.at; })
      .forEach(function (k, i, sorted) { k.raised = i > 0 && !sorted[i - 1].raised && k.at - sorted[i - 1].at < 2; });
    const chart = startChart(ctx);
    if (!chart) return;
    const c = ctx.theme.color;
    const option = baseOption(ctx);
    option.color = [ctx.theme.single || ctx.theme.series[0]];
    option.xAxis = {
      type: 'category',
      data: labels.map(chartText),
      axisLine: { lineStyle: { color: c.line } },
      axisTick: { show: false },
      axisLabel: { color: c.muted, hideOverlap: true },
      name: ctx.attr('label') || col,
      nameLocation: 'middle',
      nameGap: 28,
      nameTextStyle: { color: c.muted, fontSize: 12 },
    };
    option.yAxis = {
      type: 'value',
      minInterval: 1,
      axisLabel: { formatter: function (v) { return ctx.format(v, 'int'); }, color: c.muted },
      splitLine: { lineStyle: { color: c.line } },
    };
    option.grid.bottom = 28;
    option.series = [{
      type: 'bar',
      name: chartText(ctx.t('histogram.rows', { n: '' }).trim()),
      // The ranges past the limit in the signal colour; the sentence above says it in words.
      data: counts.map(function (n, i) { return pastRange(i) ? { value: n, itemStyle: { color: c.bad } } : n; }),
      barCategoryGap: '6%',
      itemStyle: { borderRadius: [2, 2, 0, 0] },
    }];
    if (marks.length) {
      // On an axis of ranges a line goes to the middle of the nearest range. The lines go on a second axis
      // instead, hidden, that counts in the values themselves and spans exactly the ranges.
      option.xAxis = [option.xAxis, { type: 'value', min: start, max: start + count * width, show: false }];
      option.series.push({
        type: 'scatter',
        xAxisIndex: 1,
        data: [[start, 0]],
        symbolSize: 0,
        silent: true,
        tooltip: { show: false },
        markLine: {
          silent: true,
          symbol: 'none',
          label: { color: c.ink, fontSize: 11, position: 'end' },
          data: marks.map(function (k) {
            return { xAxis: k.value, label: { formatter: chartText(k.text), distance: k.raised ? [0, 18] : 5 }, lineStyle: { color: k.limit ? c.bad : c.ink, type: 'dashed', width: 1, opacity: 0.8 } };
          }),
        },
      });
      option.grid.top = marks.some(function (k) { return k.raised; }) ? 44 : 28;
    }
    option.tooltip.trigger = 'axis';
    option.tooltip.axisPointer = { type: 'shadow', shadowStyle: { color: c.line, opacity: 0.35 } };
    option.tooltip.formatter = function (ps) {
      // The bars' own point, never the hidden series that carries the lines.
      const p = ps.filter(function (q) { return q.seriesIndex === 0; })[0] || ps[0];
      return esc(labels[p.dataIndex]) + '<br>' + esc(ctx.t('histogram.rows', { n: ctx.format(p.value, 'int') })) + ' · ' + esc(ctx.format(p.value / values.length, 'ratio'));
    };
    chart.setOption(option);
    let top = 0;
    counts.forEach(function (n, i) { if (n > counts[top]) top = i; });
    const title = ctx.attr('title');
    said(chart, ctx.t('chart.histogram') + (title ? ': ' + title : '') + '. ' + ctx.t('histogram.aria', {
      n: ctx.format(values.length, 'int'),
      bins: ctx.format(count, 'int'),
      from: ctx.format(min, format),
      to: ctx.format(max, format),
      top: labels[top],
      count: ctx.format(counts[top], 'int'),
    }) + marks.map(function (k) { return '; ' + k.text; }).join('') + '.');
    // Each range and its rows, as a table and one by one with the arrow keys.
    dataView(ctx, chart, labels, [{ name: ctx.t('histogram.rows', { n: '' }).trim(), data: counts, format: 'int' }], format);
    truncatedNote(ctx, table, true);
    return function () { chart.dispose(); };
  },
});
