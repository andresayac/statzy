import { define, fail } from '../define';
import { baseOption, chartText, describe, pointsOnHover, startChart } from '../shared/chart';
import { reachTarget, targetMark } from '../shared/compare';
import { addTitle, empty, join, make, note, truncatedNote } from '../shared/dom';
import { axisFormat, fixFormat, mixedCurrencies } from '../shared/format';
import { DAY_MS, parseDate } from '../shared/rows';

// ---- pt-pace ---------------------------------------------------------------

/** The first and last day (in days since 1970) of the month, quarter or year a day falls in. */
function periodOf(day, period) {
  const d = new Date(day * DAY_MS);
  const m = d.getUTCMonth();
  const from = period === 'year' ? 0 : period === 'quarter' ? m - (m % 3) : m;
  const months = period === 'year' ? 12 : period === 'quarter' ? 3 : 1;
  return [Date.UTC(d.getUTCFullYear(), from, 1) / DAY_MS, Date.UTC(d.getUTCFullYear(), from + months, 1) / DAY_MS - 1];
}

/** A day given in an attribute (2026-12-31), in days since 1970, or null. */
function dayAttr(ctx, name) {
  const d = parseDate(ctx.attr(name) || '');
  return d ? Math.floor(d.getTime() / DAY_MS) : null;
}

define('pt-pace', {
  charts: true,
  render: function (ctx) {
    const table = ctx.data();
    const xCol = ctx.attr('x');
    const valueCol = ctx.attr('value');
    const goalCol = ctx.attr('goal');
    const limit = ctx.attr('better') === 'down';
    addTitle(ctx);
    // Each day's total.
    const byDay = new Map();
    table.rows.forEach(function (r) {
      const d = parseDate(r[xCol]);
      const v = ctx.toNumber(r[valueCol]);
      if (!d || v === null) return;
      const day = Math.floor(d.getTime() / DAY_MS);
      byDay.set(day, (byDay.get(day) || 0) + v);
    });
    if (!byDay.size) return empty(ctx);
    const format = fixFormat(ctx, ctx.attr('format'), table.rows);
    if (format === null) return mixedCurrencies(ctx);
    const target = goalCol ? ctx.toNumber(table.rows[0][goalCol]) : ctx.number('target', NaN);
    if (!(target > 0)) fail(ctx, 'progress.noGoal');
    // The period is the one the latest day falls in, unless the page names its first and last day.
    const latest = Math.max.apply(null, Array.from(byDay.keys()));
    const range = periodOf(latest, ctx.attr('period') || 'month');
    let start = dayAttr(ctx, 'start');
    let end = dayAttr(ctx, 'end');
    if (start === null) start = range[0];
    if (end === null) end = range[1];
    if (end < start) fail(ctx, 'pace.range');
    let outside = 0;
    byDay.forEach(function (_, day) { if (day < start || day > end) outside++; });
    const through = Math.min(latest, end);
    if (through < start) return empty(ctx);
    // days="weekdays" (Monday to Friday) or "mon-sat": the pace counts only those days, and holidays leave
    // days out too; what sells on a day left out still adds to the total. The chart keeps every day.
    const daysMode = ctx.attr('days') || 'all';
    const holidays = new Set(ctx.list('holidays').map(function (h) {
      const d = parseDate(h);
      if (!d) fail(ctx, 'pace.holiday', { value: h });
      return Math.floor(d.getTime() / DAY_MS);
    }));
    const onCountedWeekday = function (d) {
      const weekday = new Date(d * DAY_MS).getUTCDay();
      return daysMode === 'weekdays' ? weekday >= 1 && weekday <= 5 : daysMode === 'mon-sat' ? weekday >= 1 : true;
    };
    const counts = function (d) { return !holidays.has(d) && onCountedWeekday(d); };
    const countBetween = function (a, b) {
      let n = 0;
      for (let d = a; d <= b; d++) if (counts(d)) n++;
      return n;
    };
    // Days of the calendar, to draw; days that count, to work out the pace.
    const spanDays = end - start + 1;
    const pastDays = through - start + 1;
    const total = countBetween(start, end);
    const elapsed = countBetween(start, through);
    const remaining = countBetween(through + 1, end);
    // The running total, day by day, and the day it first reached the target.
    const running = [];
    let actual = 0;
    let reachedOn = null;
    for (let day = start; day <= through; day++) {
      actual += byDay.get(day) || 0;
      running.push(actual);
      if (reachedOn === null && actual >= target) reachedOn = day;
    }
    const rate = elapsed > 0 ? actual / elapsed : 0;
    const projected = actual + rate * remaining;
    // At this rate, the day the running total gets to the target (when it has not yet), adding only on days that count.
    let crossing = null;
    if (reachedOn === null && rate > 0) {
      let sum = actual;
      for (let next = through + 1; next <= through + 3660; next++) {
        if (counts(next)) sum += rate;
        if (sum >= target) {
          crossing = next;
          break;
        }
      }
    }
    const working = daysMode === 'weekdays' || daysMode === 'mon-sat';
    const dayFormat = new Intl.DateTimeFormat(ctx.locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const dayText = function (d) { return dayFormat.format(new Date(d * DAY_MS)); };
    const show = function (v) { return ctx.format(v, format, table.rows); };
    const good = limit ? projected <= target : projected >= target;
    const targetName = ctx.attr('target-label') || ctx.t(limit ? 'chart.limit' : 'chart.target');

    // Three figures: so far, where it is heading, and the target.
    const figures = make('div', 'pt-pace-figures');
    const figure = function (label, value, note?, tone?) {
      const box = make('div', 'pt-pace-figure');
      const number = make('span', 'pt-pace-value' + (tone ? ' ' + tone : ''), value);
      return join(box, [make('span', 'pt-pace-label', label), number, note ? make('span', 'pt-pace-note', note) : null]);
    };
    join(figures, [
      figure(ctx.t('pace.sofar'), show(actual), ctx.t('pace.through', { date: dayText(through) })),
      figure(ctx.t('pace.projected'), show(projected), ctx.t('pace.atEnd', { date: dayText(end) }), good ? 'good' : 'bad'),
      figure(targetName, show(target)),
    ]);
    ctx.el.appendChild(figures);
    // Where that leaves it, in a sentence; the sign says it as well as the colour.
    const sentence = [];
    if (limit) {
      if (reachedOn !== null) sentence.push(ctx.t('pace.overSince', { date: dayText(reachedOn) }));
      else if (!good && crossing !== null) sentence.push(ctx.t('pace.over', { date: dayText(crossing), value: show(projected - target) }));
      else sentence.push(ctx.t('pace.under', { value: show(target - projected) }));
      if (reachedOn === null && remaining > 0) sentence.push(ctx.t(working ? 'pace.leftWork' : 'pace.left', { value: show((target - actual) / remaining) }));
    } else {
      if (reachedOn !== null) sentence.push(ctx.t('pace.reached', { date: dayText(reachedOn) }));
      else if (good && crossing !== null) sentence.push(ctx.t('pace.reaches', { date: dayText(crossing) }));
      else sentence.push(ctx.t('pace.short', { value: show(target - projected) }));
      if (reachedOn === null && remaining > 0) sentence.push(ctx.t(working ? 'pace.neededWork' : 'pace.needed', { value: show((target - actual) / remaining) }));
    }
    const says = make('p', 'pt-pace-says ' + (good ? 'good' : 'bad'), (good ? '✓ ' : '⚠︎ ') + sentence.join(' '));
    ctx.el.appendChild(says);
    // Which days the pace counts, when not all of them.
    // Only the holidays that take a day from this period: in it, and on a day that would count. A list
    // for the whole year names only this month's.
    let holidaysIn = 0;
    holidays.forEach(function (d) { if (d >= start && d <= end && onCountedWeekday(d)) holidaysIn++; });
    if (working || holidaysIn) {
      const counted = [working ? ctx.t(daysMode === 'weekdays' ? 'pace.weekdays' : 'pace.monSat') : '', holidaysIn ? ctx.t('pace.holidaysOut', { n: holidaysIn }) : ''];
      ctx.el.appendChild(make('p', 'pt-pace-days', counted.filter(Boolean).join(' ')));
    }

    const chart = startChart(ctx, 220);
    if (!chart) return;
    const c = ctx.theme.color;
    const labels = [];
    const soFar = [];
    const ahead = [];
    const even = [];
    for (let i = 0; i < spanDays; i++) {
      labels.push(dayText(start + i));
      soFar.push(i < pastDays ? running[i] : null);
      // The projection starts where the running total is now, and grows on the days that count.
      ahead.push(i < pastDays - 1 ? null : actual + rate * countBetween(through + 1, start + i));
      even.push(total > 0 ? (target * countBetween(start, start + i)) / total : null);
    }
    const accent = ctx.theme.single || ctx.theme.series[0];
    const option = baseOption(ctx);
    option.xAxis = {
      type: 'category',
      data: labels.map(chartText),
      boundaryGap: false,
      axisLine: { lineStyle: { color: c.line } },
      axisTick: { show: false },
      axisLabel: { color: c.muted, hideOverlap: true },
    };
    option.yAxis = {
      type: 'value',
      axisLabel: { formatter: axisFormat(ctx, format), color: c.muted, hideOverlap: true },
      splitLine: { lineStyle: { color: c.line } },
    };
    reachTarget(option.yAxis, target, 0, Math.max(projected, actual));
    const line = function (name, data, style) {
      return Object.assign({ name: chartText(name), type: 'line', data: data, showSymbol: false, emphasis: { disabled: true } }, style);
    };
    const named = { sofar: ctx.t('pace.sofar'), projected: ctx.t('pace.projected'), even: ctx.t('pace.even') };
    option.series = [
      line(named.even, even, { color: c.muted, lineStyle: { width: 1, type: 'dotted' }, z: 1 }),
      line(named.projected, ahead, { color: good ? accent : c.bad, lineStyle: { width: 2, type: 'dashed' }, z: 2 }),
      line(named.sofar, soFar, {
        color: accent,
        lineStyle: { width: 2 },
        areaStyle: { opacity: 0.12 },
        z: 3,
        markLine: targetMark(ctx, target, targetName, format, false, 'insideStartTop'),
      }),
    ];
    option.tooltip.trigger = 'axis';
    option.tooltip.axisPointer = { type: 'line', lineStyle: { color: c.muted, type: 'dashed' } };
    option.tooltip.valueFormatter = function (v) { return show(v); };
    option.grid.right = 24;
    chart.setOption(option);
    describe(ctx, chart, 'chart.pace', labels, [
      { name: named.sofar, data: soFar },
      { name: named.projected, data: ahead },
      { name: named.even, data: even },
    ], format);
    // The drawing in words leads with where it is heading.
    const host = chart.getDom();
    host.setAttribute('aria-label', host.getAttribute('aria-label') + ' ' + says.textContent.replace(/^\S+ /, ''));
    pointsOnHover(ctx, chart, 'x', function (k) {
      return k < pastDays ? { label: labels[k], column: valueCol } : null;
    });
    if (outside) note(ctx, ctx.t('pace.outside', { n: ctx.format(outside, 'int'), from: dayText(start), to: dayText(end) }));
    truncatedNote(ctx, table, true);
    return function () { chart.dispose(); };
  },
});
