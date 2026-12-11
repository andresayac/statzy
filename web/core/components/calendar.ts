import { define } from '../define';
import { baseOption, itemsOnHover, startChart, widthOf } from '../shared/chart';
import { shadeScale } from '../shared/colour';
import { addTitle, empty, esc, note, said, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';
import { DAY_MS, parseDate } from '../shared/rows';

/** A calendar shows at most a year: its last 371 days (53 weeks). */
const CALENDAR_DAYS = 371;

define('pt-calendar', {
  charts: true,
  render: function (ctx) {
    const table = ctx.data();
    const dateCol = ctx.attr('date');
    const valueCol = ctx.attr('value');
    const agg = ctx.attr('aggregate') || 'sum';
    let format = ctx.attr('format');
    addTitle(ctx);
    const byDay = new Map();
    table.rows.forEach(function (r) {
      const d = parseDate(r[dateCol]);
      if (!d) return;
      const key = d.toISOString().slice(0, 10);
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(r);
    });
    if (!byDay.size) return empty(ctx);
    format = fixFormat(ctx, format, table.rows);
    if (format === null) return mixedCurrencies(ctx);
    const days = Array.from(byDay.keys()).sort();
    const first = days[0];
    const last = days[days.length - 1];
    let from = first;
    const cut = (Date.parse(last) - Date.parse(first)) / DAY_MS >= CALENDAR_DAYS;
    if (cut) from = new Date(Date.parse(last) - (CALENDAR_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
    const data = [];
    let low = Infinity;
    let high = -Infinity;
    days.forEach(function (day) {
      if (day < from) return;
      const rows = byDay.get(day);
      const v = ctx.toNumber(ctx.aggregate(rows.map(function (r) { return r[valueCol]; }), agg));
      if (v === null) return;
      data.push({ value: [day, v], rows: rows });
      if (v < low) low = v;
      if (v > high) high = v;
    });
    if (!data.length) return empty(ctx);
    const c = ctx.theme.color;
    const weekday = new Intl.DateTimeFormat(ctx.locale, { weekday: 'narrow', timeZone: 'UTC' });
    const month = new Intl.DateTimeFormat(ctx.locale, { month: 'short', timeZone: 'UTC' });
    const full = new Intl.DateTimeFormat(ctx.locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    // 7 January 2024 was a Sunday: the names start there, as ECharts reads them.
    const dayNames = [0, 1, 2, 3, 4, 5, 6].map(function (i) { return weekday.format(new Date(Date.UTC(2024, 0, 7 + i))); });
    const monthNames = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(function (i) { return month.format(new Date(Date.UTC(2024, i, 1))); });
    const chart = startChart(ctx);
    if (!chart) return;
    // A few days still read as a calendar: at least eight weeks are drawn, ending on the last day.
    const start = Date.parse(last) - (8 * 7 - 1) * DAY_MS < Date.parse(from) ? new Date(Date.parse(last) - (8 * 7 - 1) * DAY_MS).toISOString().slice(0, 10) : from;
    const weeks = Math.ceil((Date.parse(last) - Date.parse(start)) / DAY_MS / 7) + 2;
    const fixedHeight = ctx.number('height', 0) > 0;
    const narrowMonth = new Intl.DateTimeFormat(ctx.locale, { month: 'narrow', timeZone: 'UTC' });
    const narrowNames = monthNames.map(function (_, i) { return narrowMonth.format(new Date(Date.UTC(2024, i, 1))); });
    /** Square days as large as the width allows (8 to 18 px); months as one letter when the days are small. */
    function layout() {
      const cell = Math.max(8, Math.min(18, Math.floor((widthOf(chart) - 38) / weeks)));
      if (!fixedHeight) {
        chart.getDom().style.height = 7 * cell + 72 + 'px';
        chart.resize();
      }
      return { cell: cell, months: cell < 12 ? narrowNames : monthNames };
    }
    const sized = layout();
    const option = baseOption(ctx);
    option.calendar = {
      range: [start, last],
      top: 28,
      left: 30,
      // With square days the calendar is as wide as its weeks; only a fixed height stretches it to the edge.
      right: fixedHeight ? 8 : undefined,
      bottom: 44,
      cellSize: fixedHeight ? ['auto', 'auto'] : [sized.cell, sized.cell],
      orient: 'horizontal',
      splitLine: { show: false },
      yearLabel: { show: false },
      dayLabel: { firstDay: 1, nameMap: dayNames, color: c.muted, fontSize: 11 },
      monthLabel: { nameMap: sized.months, color: c.muted, fontSize: 11 },
      itemStyle: { color: c.sunken, borderColor: c.surface, borderWidth: 2 },
    };
    let drawnCell = sized.cell;
    ctx.onResize(function () {
      const next = layout();
      if (next.cell === drawnCell) return;
      drawnCell = next.cell;
      chart.setOption({ calendar: { cellSize: fixedHeight ? ['auto', 'auto'] : [next.cell, next.cell], monthLabel: { nameMap: next.months } } });
    });
    option.visualMap = shadeScale(ctx, low, high, format);
    option.series = [{ type: 'heatmap', coordinateSystem: 'calendar', data: data }];
    option.tooltip.trigger = 'item';
    option.tooltip.formatter = function (p) {
      return esc(full.format(new Date(p.value[0] + 'T00:00:00Z'))) + '<br><strong>' + esc(ctx.format(p.value[1], format, p.data.rows)) + '</strong>';
    };
    chart.setOption(option);
    itemsOnHover(ctx, chart, function (p) {
      const rows = p.data.rows || [];
      return rows.length ? { label: full.format(new Date(p.value[0] + 'T00:00:00Z')), column: valueCol, row: rows[0] } : null;
    });
    const top = data.reduce(function (a, b) { return b.value[1] > a.value[1] ? b : a; });
    const title = ctx.attr('title');
    said(chart, ctx.t('chart.calendar') + (title ? ': ' + title : '') + '. ' + ctx.t('calendar.aria', {
      n: ctx.format(data.length, 'int'),
      from: full.format(new Date(from + 'T00:00:00Z')),
      to: full.format(new Date(last + 'T00:00:00Z')),
      top: full.format(new Date(top.value[0] + 'T00:00:00Z')),
      value: ctx.format(top.value[1], format),
    }) + '.');
    if (cut) note(ctx, ctx.t('calendar.limited'));
    truncatedNote(ctx, table, true);
    return function () { chart.dispose(); };
  },
});
