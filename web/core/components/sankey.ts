import { define, fail } from '../define';
import { baseOption, chartText, dataView, startChart } from '../shared/chart';
import { seriesColors } from '../shared/colour';
import { addTitle, empty, esc, nameOf, said, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';

// ---- pt-sankey -------------------------------------------------------------

const SANKEY_NODES = 60;

define('pt-sankey', {
  charts: true,
  render: function (ctx) {
    const table = ctx.data();
    const fromCol = ctx.attr('from');
    const toCol = ctx.attr('to');
    const valueCol = ctx.attr('value');
    let format = ctx.attr('format');
    addTitle(ctx);
    // One link per pair of stages; a stage that flows into itself is not a flow.
    const links = new Map();
    const names = [];
    const known = new Set();
    const add = function (n) {
      if (!known.has(n)) {
        known.add(n);
        names.push(n);
      }
    };
    table.rows.forEach(function (r) {
      const v = ctx.toNumber(r[valueCol]) || 0;
      const a = nameOf(r[fromCol]);
      const b = nameOf(r[toCol]);
      if (v <= 0 || a === b) return;
      add(a);
      add(b);
      const key = JSON.stringify([a, b]);
      const link = links.get(key);
      if (!link) links.set(key, { source: a, target: b, value: v });
      else link.value += v;
    });
    if (!links.size) return empty(ctx);
    format = fixFormat(ctx, format, table.rows);
    if (format === null) return mixedCurrencies(ctx);
    if (names.length > SANKEY_NODES) fail(ctx, 'sankey.tooMany', { n: ctx.format(names.length, 'int'), max: SANKEY_NODES });
    // Stages in order: a flow back to an earlier stage has no place to go.
    const into = new Map(names.map(function (n) { return [n, 0]; }));
    const out = new Map(names.map(function (n) { return [n, []]; }));
    links.forEach(function (l) {
      into.set(l.target, into.get(l.target) + 1);
      out.get(l.source).push(l);
    });
    const ready = names.filter(function (n) { return into.get(n) === 0; });
    /** The stages from the first to the last, as the flows go. */
    const ordered = [];
    let placed = 0;
    while (ready.length) {
      const n = ready.shift();
      ordered.push(n);
      placed++;
      out.get(n).forEach(function (l) {
        into.set(l.target, into.get(l.target) - 1);
        if (into.get(l.target) === 0) ready.push(l.target);
      });
    }
    if (placed < names.length) {
      const back = Array.from(links.values()).filter(function (l) { return into.get(l.target) > 0 && into.get(l.source) > 0; })[0] || links.values().next().value;
      fail(ctx, 'sankey.loop', { from: back.source, to: back.target });
    }
    const chart = startChart(ctx, 320);
    if (!chart) return;
    const c = ctx.theme.color;
    const colors = seriesColors(ctx, names.length);
    // The last stages (no flow out) are the outcomes: their names go inside the chart, left of
    // their node, where there is room, instead of past the right edge where they were cut off.
    // Every name is cut to a share of the width, so a long one never runs over the flows.
    const labelWidth = Math.max(72, Math.round((ctx.el.clientWidth || 600) * 0.3));
    const option = baseOption(ctx);
    option.series = [
      {
        type: 'sankey',
        data: names.map(function (n, i) {
          const node: any = { name: chartText(n), itemStyle: { color: colors[i], borderWidth: 0 } };
          if (!out.get(n).length) node.label = { position: 'left' };
          return node;
        }),
        links: Array.from(links.values()).map(function (l) { return { source: chartText(l.source), target: chartText(l.target), value: l.value }; }),
        nodeAlign: 'justify',
        nodeWidth: 14,
        nodeGap: 12,
        left: 4,
        right: 4,
        top: 8,
        bottom: 8,
        emphasis: { focus: 'adjacency' },
        lineStyle: { color: 'gradient', opacity: 0.32, curveness: 0.5 },
        label: { color: c.ink, fontSize: 12, width: labelWidth, overflow: 'truncate' },
      },
    ];
    option.tooltip.trigger = 'item';
    option.tooltip.formatter = function (p) {
      if (p.dataType === 'edge') return esc(p.data.source) + ' → ' + esc(p.data.target) + ': ' + esc(ctx.format(p.data.value, format));
      return esc(p.name) + ': ' + esc(ctx.format(p.value, format));
    };
    chart.setOption(option);
    const title = ctx.attr('title');
    const biggest = Array.from(links.values()).sort(function (a, b) { return b.value - a.value; }).slice(0, 5);
    said(chart, ctx.t('chart.sankey') + (title ? ': ' + title : '') + '. ' + ctx.t('sankey.aria', {
      n: ctx.format(names.length, 'int'),
      list: biggest.map(function (l) { return l.source + ' → ' + l.target + ' ' + ctx.format(l.value, format); }).join(', '),
    }) + '.');
    // Each stage, from the first to the last, with what flows into it and out of it: a table, and the arrow keys.
    const sum = function (n, side) {
      let total = null;
      links.forEach(function (l) { if (l[side] === n) total = (total || 0) + l.value; });
      return total;
    };
    dataView(
      ctx,
      chart,
      ordered,
      [{ name: ctx.t('sankey.in'), data: ordered.map(function (n) { return sum(n, 'target'); }) }, { name: ctx.t('sankey.out'), data: ordered.map(function (n) { return sum(n, 'source'); }) }],
      format,
      function (i) { return { seriesIndex: 0, dataIndex: names.indexOf(ordered[i]) }; },
    );
    truncatedNote(ctx, table, true);
    return function () { chart.dispose(); };
  },
});
