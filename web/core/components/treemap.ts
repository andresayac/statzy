import { define } from '../define';
import { baseOption, chartText, dataView, startChart } from '../shared/chart';
import { seriesColors, textOn } from '../shared/colour';
import { addTitle, empty, esc, nameOf, note, said, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';
import { keepLargest } from '../shared/rows';

// ---- pt-treemap ------------------------------------------------------------

const TREEMAP_LIMIT = 30;

define('pt-treemap', {
  charts: true,
  render: function (ctx) {
    const table = ctx.data();
    const groupCol = ctx.attr('group');
    const parentCol = ctx.attr('parent');
    const valueCol = ctx.attr('value');
    let format = ctx.attr('format');
    const limit = ctx.number('limit', TREEMAP_LIMIT);
    addTitle(ctx);
    // Areas show positive totals: a group whose total is zero or negative has no area. The chart
    // says how many were left out, so its shares are never read as shares of the whole.
    const rows = table.rows.filter(function (r) { return ctx.toNumber(r[valueCol]) !== null; });
    if (!rows.length) return empty(ctx);
    format = fixFormat(ctx, format, rows);
    if (format === null) return mixedCurrencies(ctx);
    let leftOut = 0;
    const byValue = function (a, b) { return b.value - a.value; };
    const groupsOf = function (list) {
      const sums = new Map();
      list.forEach(function (r) {
        const k = nameOf(r[groupCol]);
        sums.set(k, (sums.get(k) || 0) + ctx.toNumber(r[valueCol]));
      });
      const all = Array.from(sums, function (e) { return { name: e[0], value: e[1] }; });
      const kept = all.filter(function (g) { return g.value > 0; });
      leftOut += all.length - kept.length;
      return kept.sort(byValue);
    };
    let nodes;
    if (parentCol) {
      const parents = new Map();
      rows.forEach(function (r) {
        const p = nameOf(r[parentCol]);
        if (!parents.has(p)) parents.set(p, []);
        parents.get(p).push(r);
      });
      nodes = Array.from(parents, function (e) {
        const groups = groupsOf(e[1]);
        if (!groups.length) return null;
        const children = keepLargest(ctx, groups, limit);
        return { name: e[0], value: children.reduce(function (acc, c) { return acc + c.value; }, 0), children: children };
      })
        .filter(Boolean)
        .sort(byValue);
      // Parents past the limit go into "Other", as children do: their amount stays in the total.
      nodes = keepLargest(ctx, nodes, limit);
    } else {
      nodes = keepLargest(ctx, groupsOf(rows), limit);
    }
    if (!nodes.length) {
      empty(ctx);
      if (leftOut) note(ctx, ctx.t('treemap.leftOut', { n: ctx.format(leftOut, 'int') }));
      return;
    }
    const total = nodes.reduce(function (acc, n) { return acc + n.value; }, 0);
    const colors = seriesColors(ctx, nodes.length);
    const c = ctx.theme.color;
    const paint = function (node, color) {
      const fill = node.other ? ctx.theme.color.muted : color;
      return {
        name: chartText(node.name),
        value: node.value,
        itemStyle: { color: fill },
        label: { color: textOn(fill), opacity: 1 },
        children: node.children ? node.children.map(function (child) { return paint(child, color); }) : undefined,
      };
    };
    const chart = startChart(ctx);
    if (!chart) return;
    const option = baseOption(ctx);
    option.series = [
      {
        type: 'treemap',
        data: nodes.map(function (n, i) { return paint(n, colors[i]); }),
        // Its labels fade in on their own animation, which a drawing for paper (or a quick resize)
        // can catch at its first frame, all but invisible: the treemap never animates.
        animation: false,
        animationDurationUpdate: 0,
        roam: false,
        nodeClick: false,
        breadcrumb: { show: false },
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        label: {
          show: true,
          position: 'insideTopLeft',
          distance: 6,
          fontSize: 12,
          lineHeight: 16,
          overflow: 'truncate',
          textBorderWidth: 0,
          textShadowBlur: 0,
          formatter: function (p) { return p.name + '\n' + ctx.format(p.value, format); },
        },
        upperLabel: parentCol ? { show: true, height: 22, fontSize: 12, fontWeight: 600, color: c.ink, textBorderWidth: 0, textShadowBlur: 0 } : { show: false },
        itemStyle: { borderColor: c.surface, borderWidth: 2, gapWidth: 2, borderRadius: 2 },
        levels: parentCol ? [{ itemStyle: { borderColor: c.surface, borderWidth: 3, gapWidth: 3 } }, { itemStyle: { borderWidth: 1, gapWidth: 1 } }] : undefined,
      },
    ];
    option.tooltip.trigger = 'item';
    option.tooltip.formatter = function (p) {
      const path = (p.treePathInfo || []).slice(1).map(function (n) { return esc(n.name); }).join(' · ') || esc(p.name);
      return path + '<br>' + esc(ctx.format(p.value, format)) + ' · ' + esc(ctx.format(total ? p.value / total : 0, 'ratio'));
    };
    chart.setOption(option);
    const title = ctx.attr('title');
    said(chart, ctx.t('chart.treemap') + (title ? ': ' + title : '') + '. ' + ctx.t('chart.largest', {
      n: ctx.format(nodes.length, 'int'),
      list: nodes.slice(0, 5).map(function (n) { return n.name + ' ' + ctx.format(n.value, format) + ' (' + ctx.format(total ? n.value / total : 0, 'ratio') + ')'; }).join(', '),
    }) + '.');
    // Every box, each group before its parts, as a table and one by one with the arrow keys. The chart numbers its
    // boxes the same way, after the root it adds above them.
    const boxes = [];
    const walk = function (list, path) {
      list.forEach(function (n) {
        const name = path ? path + ' · ' + n.name : n.name;
        boxes.push({ name: name, value: n.value });
        if (n.children) walk(n.children, name);
      });
    };
    walk(nodes, '');
    dataView(
      ctx,
      chart,
      boxes.map(function (b) { return b.name; }),
      [{ name: ctx.attr('label') || valueCol, data: boxes.map(function (b) { return b.value; }) }, { name: ctx.t('treemap.share'), data: boxes.map(function (b) { return total ? b.value / total : 0; }), format: 'ratio' }],
      format,
      function (i) { return { seriesIndex: 0, dataIndex: i + 1 }; },
    );
    if (leftOut) note(ctx, ctx.t('treemap.leftOut', { n: ctx.format(leftOut, 'int') }));
    truncatedNote(ctx, table, true);
    return function () { chart.dispose(); };
  },
});
