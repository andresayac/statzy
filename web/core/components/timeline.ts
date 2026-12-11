import { define, fail } from '../define';
import { MAX_LINES, baseOption, chartText, itemsOnHover, legend, startChart } from '../shared/chart';
import { seriesColors } from '../shared/colour';
import { addTitle, empty, esc, make, nameOf, note, said, truncatedNote } from '../shared/dom';
import { DAY_MS, parseDate } from '../shared/rows';

// ---- pt-timeline -----------------------------------------------------------

const TIMELINE_PEOPLE = 40;

define('pt-timeline', {
  charts: true,
  render: function (ctx) {
    const table = ctx.data();
    const personCol = ctx.attr('person');
    const startCol = ctx.attr('start');
    const endCol = ctx.attr('end');
    const labelCol = ctx.attr('label');
    const statusCol = ctx.attr('status');
    const progressCol = ctx.attr('progress');
    addTitle(ctx);
    let items = [];
    table.rows.forEach(function (r) {
      const s = parseDate(r[startCol]);
      if (!s) return;
      const e = endCol ? parseDate(r[endCol]) : null;
      items.push({ row: r, person: nameOf(r[personCol]), start: s.getTime(), end: Math.max(s.getTime(), e ? e.getTime() : s.getTime()) });
    });
    if (!items.length) return empty(ctx);
    // progress: the share done, 0 to 1 (or 0 to 100, when some value is over 1).
    if (progressCol) {
      const doneShares = items.map(function (it) { return ctx.toNumber(it.row[progressCol]); });
      const asPercent = doneShares.some(function (v) { return v !== null && v > 1; });
      items.forEach(function (it, i) { it.done = doneShares[i] === null ? null : Math.max(0, Math.min(1, asPercent ? doneShares[i] / 100 : doneShares[i])); });
    }
    // today="2026-12-09", a date from a filter, or "now" (the clock of whoever looks): a line across, and what is late.
    let todayAt = null;
    const asked = (ctx.attr('today') || '').trim();
    if (asked === 'now') {
      const now = new Date();
      // Dates are read as written, as if they were UTC: the clock's own date and time, written the same way.
      todayAt = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes());
    } else if (asked) {
      const todayDate = parseDate(asked);
      if (!todayDate) fail(ctx, 'timeline.today', { value: asked });
      todayAt = todayDate.getTime();
    }
    // Late: its end has passed and it is not done. Only known with progress.
    items.forEach(function (it) { it.late = todayAt !== null && it.done !== undefined && it.done !== null && it.done < 1 && it.end < todayAt; });
    const peopleAll = [];
    const seen = new Set();
    items.forEach(function (it) {
      if (!seen.has(it.person)) {
        seen.add(it.person);
        peopleAll.push(it.person);
      }
    });
    const people = peopleAll.slice(0, ctx.number('max-people', TIMELINE_PEOPLE));
    const lane = new Map(people.map(function (p, i) { return [p, i]; }));
    items = items.filter(function (it) { return lane.has(it.person); });
    // One colour per status (a legend says which), the largest eight; the rest together.
    const groups = new Map();
    items.forEach(function (it) {
      const k = statusCol ? nameOf(it.row[statusCol]) : '';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    });
    const names = Array.from(groups.keys()).sort(function (a, b) { return groups.get(b).length - groups.get(a).length; });
    // statuses: the colours go by its order, so a status has the same colour whatever else the data has
    // (one person's day and another's); the ones it leaves out go together.
    const fixed = statusCol ? ctx.list('statuses') : [];
    const kept = fixed.length
      ? fixed.filter(function (k) { return groups.has(k); })
      : names.length > MAX_LINES ? names.slice(0, MAX_LINES - 1) : names;
    const series = kept.map(function (k) { return { name: k, items: groups.get(k) }; });
    const others = names.filter(function (k) { return kept.indexOf(k) < 0; });
    if (others.length) {
      series.push({ name: ctx.t('chart.other'), items: others.reduce(function (acc, k) { return acc.concat(groups.get(k)); }, []) });
    }
    const withTime = ctx.kind(startCol) === 'datetime' && items.some(function (it) { return it.start % DAY_MS !== 0 || it.end % DAY_MS !== 0; });
    const when = new Intl.DateTimeFormat(ctx.locale, withTime ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' } : { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    // All in one day: the axis says the hours, the tooltip the day too.
    const oneDay = withTime && items.every(function (it) { return Math.floor(it.start / DAY_MS) === Math.floor(items[0].start / DAY_MS) && it.end - Math.floor(it.start / DAY_MS) * DAY_MS <= DAY_MS; });
    const axisWhen = oneDay ? new Intl.DateTimeFormat(ctx.locale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) : when;
    const echarts = ctx.libs.echarts as any;
    const chart = startChart(ctx);
    if (!chart) return;
    if (!ctx.attr('height')) {
      chart.getDom().style.height = Math.max(160, people.length * 32 + (series.length > 1 ? 96 : 64)) + 'px';
      chart.resize();
    }
    const c = ctx.theme.color;
    let colors = seriesColors(ctx, series.length, series.length === 1);
    if (fixed.length) {
      const palette = seriesColors(ctx, fixed.length, false);
      colors = series.map(function (s) {
        const at = fixed.indexOf(s.name);
        return at >= 0 ? palette[at] : c.muted;
      });
    }
    const option = baseOption(ctx);
    option.xAxis = {
      type: 'time',
      axisLine: { lineStyle: { color: c.line } },
      splitLine: { show: true, lineStyle: { color: c.line } },
      axisLabel: { color: c.muted, hideOverlap: true, formatter: function (v) { return axisWhen.format(new Date(v)); } },
    };
    option.grid.right = 40;
    option.yAxis = {
      type: 'category',
      data: people.map(chartText),
      inverse: true,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: c.line } },
      axisLabel: { color: c.ink, width: 140, overflow: 'truncate' },
    };
    option.grid.top = series.length > 1 ? 36 : 12;
    const bar = function (params, api) {
      const y = api.value(0);
      const a = api.coord([api.value(1), y]);
      const b = api.coord([api.value(2), y]);
      const height = api.size([0, 1])[1] * 0.56;
      const shape = { x: a[0], y: a[1] - height / 2, width: Math.max(b[0] - a[0], 3), height: height };
      const area = params.coordSys;
      const clip = function (s) {
        return echarts && echarts.graphic && echarts.graphic.clipRectByRect ? echarts.graphic.clipRectByRect(s, { x: area.x, y: area.y, width: area.width, height: area.height }) : s;
      };
      const clipped = clip(shape);
      if (!clipped) return null;
      clipped.r = 2;
      const style = api.style();
      const done = api.value(3);
      const late = api.value(4) === 1;
      if (!(done >= 0)) return { type: 'rect', transition: ['shape'], shape: clipped, style: style };
      // With progress: the whole bar light, the part done in full, and a late one outlined in the signal colour.
      const children = [{ type: 'rect', shape: clipped, style: Object.assign({}, style, { opacity: 0.32 }) }];
      const part = done > 0 ? clip({ x: shape.x, y: shape.y, width: shape.width * done, height: shape.height }) : null;
      if (part) {
        part.r = 2;
        children.push({ type: 'rect', shape: part, style: style });
      }
      if (late) children.push({ type: 'rect', shape: Object.assign({}, clipped), style: { fill: 'none', stroke: c.bad, lineWidth: 2 } });
      return { type: 'group', children: children };
    };
    option.series = series.map(function (s, i) {
      return {
        name: chartText(s.name || ctx.attr('title') || personCol),
        type: 'custom',
        renderItem: bar,
        itemStyle: { color: colors[i] },
        encode: { x: [1, 2], y: 0 },
        data: s.items.map(function (it) {
          // With progress, two more values: the share done (-1 when unknown) and whether it is late.
          const value = [lane.get(it.person), it.start, it.end];
          if (progressCol) value.push(it.done === undefined || it.done === null ? -1 : it.done, it.late ? 1 : 0);
          return { value: value, item: it };
        }),
      };
    });
    if (todayAt !== null && option.series.length) {
      option.series[0].markLine = {
        silent: true,
        symbol: 'none',
        lineStyle: { color: c.ink, type: 'dashed', width: 1, opacity: 0.8 },
        label: { color: c.ink, fontSize: 11, position: 'start', formatter: chartText(ctx.t('timeline.todayLine')) },
        data: [{ xAxis: todayAt }],
      };
      option.grid.top = Math.max(option.grid.top, 28);
    }
    if (series.length > 1) option.legend = legend(ctx);
    option.tooltip.trigger = 'item';
    option.tooltip.formatter = function (p) {
      const it = p.data.item;
      const head = esc(it.person) + (labelCol ? ' · ' + esc(nameOf(it.row[labelCol])) : '');
      const span = esc(when.format(new Date(it.start))) + (it.end > it.start ? ' – ' + esc(when.format(new Date(it.end))) : '');
      const done = it.done === undefined || it.done === null ? '' : '<br>' + esc(ctx.t('timeline.done', { pct: ctx.format(it.done, 'ratio') }));
      const late = it.late ? '<br>⚠︎ ' + esc(ctx.t('timeline.lateOne')) : '';
      return '<strong>' + head + '</strong><br>' + span + (statusCol ? '<br>' + esc(nameOf(it.row[statusCol])) : '') + done + late;
    };
    chart.setOption(option);
    itemsOnHover(ctx, chart, function (p) {
      const it = p.data.item;
      return it ? { label: it.person + (labelCol ? ' · ' + nameOf(it.row[labelCol]) : ''), column: labelCol || personCol, row: it.row } : null;
    });
    const title = ctx.attr('title');
    const min = Math.min.apply(null, items.map(function (it) { return it.start; }));
    const max = Math.max.apply(null, items.map(function (it) { return it.end; }));
    said(chart, ctx.t('chart.timeline') + (title ? ': ' + title : '') + '. ' + ctx.t('timeline.aria', {
      n: ctx.format(items.length, 'int'),
      people: ctx.format(people.length, 'int'),
      from: when.format(new Date(min)),
      to: when.format(new Date(max)),
    }) + '.');
    // What is late, in words with its sign: the outline on the bar is only colour.
    const lateOnes = items.filter(function (it) { return it.late; });
    if (lateOnes.length) {
      const lateNames = lateOnes.slice(0, 5).map(function (it) { return labelCol ? nameOf(it.row[labelCol]) : it.person; });
      ctx.el.appendChild(make('p', 'pt-timeline-late', '⚠︎ ' + ctx.t('timeline.late', { n: ctx.format(lateOnes.length, 'int'), list: lateNames.join(', ') })));
    }
    if (people.length < peopleAll.length) note(ctx, ctx.t('timeline.limited', { n: ctx.format(people.length, 'int'), total: ctx.format(peopleAll.length, 'int') }));
    truncatedNote(ctx, table);
    return function () { chart.dispose(); };
  },
});
