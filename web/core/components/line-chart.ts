import { checkColumn, checkFormat, columnSet, define, fail } from '../define';
import { MAX_LINES, baseOption, chartText, describe, legend, longest, pointsOnHover, startChart, widthOf } from '../shared/chart';
import { seriesColors } from '../shared/colour';
import { chartTarget, saidTarget } from '../shared/compare';
import { addTitle, empty, esc, make, nameOf, truncatedNote } from '../shared/dom';
import { axisFormat, fixFormat } from '../shared/format';
import { eventPlaces, eventsWanted, markEvents } from '../shared/events';
import { DAY_MS, dateLabels, inOrder, parseDate } from '../shared/rows';

/** The measure each chart shows, so drawing it again (to print it light) keeps the person's choice. */
const chosenMeasure = new WeakMap();

// ---- a forecast on a line chart -----------------------------------------------

/** The z value that leaves 10 % on each side of a normal curve: 8 values in 10 fall within it. */
const Z80 = 1.2816;

/**
 * A straight line through a series' points (least squares), carried n points past its end, with the
 * range 8 values in 10 would fall in: wider the further it goes. Null with fewer than three points.
 */
function forecastOf(data, n) {
  const pts = [];
  data.forEach(function (v, i) { if (v !== null && v !== undefined) pts.push([i, v]); });
  if (pts.length < 3) return null;
  const k = pts.length;
  const mx = pts.reduce(function (s, p) { return s + p[0]; }, 0) / k;
  const my = pts.reduce(function (s, p) { return s + p[1]; }, 0) / k;
  const sxx = pts.reduce(function (s, p) { return s + (p[0] - mx) * (p[0] - mx); }, 0);
  const sxy = pts.reduce(function (s, p) { return s + (p[0] - mx) * (p[1] - my); }, 0);
  const b = sxy / sxx;
  const a = my - b * mx;
  const sse = pts.reduce(function (s, p) { const e = p[1] - (a + b * p[0]); return s + e * e; }, 0);
  const spread = Math.sqrt(sse / (k - 2));
  const last = data.length - 1;
  const out = { values: [], low: [], high: [], points: k, atLast: a + b * last };
  for (let j = 1; j <= n; j++) {
    const x = last + j;
    const fit = a + b * x;
    const half = Z80 * spread * Math.sqrt(1 + 1 / k + ((x - mx) * (x - mx)) / sxx);
    out.values.push(fit);
    out.low.push(fit - half);
    out.high.push(fit + half);
  }
  return out;
}

/** scenarios="Low:1%, Base:3%, High:6%" as [{ name, rate }]: a share of growth a point, with or without its % sign. */
function scenariosOf(ctx) {
  return ctx.list('scenarios').map(function (item) {
    const i = item.lastIndexOf(':');
    const rate = i > 0 ? Number(item.slice(i + 1).replace('%', '').trim()) : NaN;
    if (!Number.isFinite(rate) || rate <= -100) fail(ctx, 'attr.pair', { attribute: 'scenarios', item: item, example: 'Low:1%, Base:3%, High:6%' });
    return { name: item.slice(0, i).trim(), rate: rate / 100 };
  });
}

/** Weeks a forecast by weekday looks back over. */
const FORECAST_WEEKS = 4;

/**
 * A forecast for data with a weekly rhythm (low weekends): each day ahead is the average of the same weekday
 * over the last four weeks, with the range 8 values in 10 of that weekday would fall in. One point a day only.
 */
function weekdayForecastOf(ctx, column, keys, data, n) {
  const kind = ctx.kind(column);
  const days = keys.map(function (k) {
    const d = kind === 'date' || kind === 'datetime' ? parseDate(k) : null;
    return d ? Math.floor(d.getTime() / DAY_MS) : null;
  });
  const daily = days.length >= 7 && days.every(function (d, i) { return d !== null && (i === 0 || d - days[i - 1] === 1); });
  if (!daily) fail(ctx, 'forecast.daily');
  const last = days[days.length - 1];
  const out = { values: [], low: [], high: [], weeks: FORECAST_WEEKS, atLast: data[data.length - 1] };
  for (let j = 1; j <= n; j++) {
    const day = last + j;
    // The same weekday in the last four weeks: 7, 14, 21 and 28 days before the first day ahead of it.
    const same = [];
    for (let w = 1; w <= FORECAST_WEEKS; w++) {
      const back = day - 7 * Math.ceil(j / 7) - 7 * (w - 1);
      const at = days.indexOf(back);
      if (at >= 0 && data[at] !== null && data[at] !== undefined) same.push(data[at]);
    }
    if (!same.length) {
      out.values.push(null);
      out.low.push(null);
      out.high.push(null);
      continue;
    }
    const mean = same.reduce(function (a, b) { return a + b; }, 0) / same.length;
    const spread = same.length > 1 ? Math.sqrt(same.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / (same.length - 1)) : 0;
    const half = Z80 * spread * Math.sqrt(1 + 1 / same.length);
    out.values.push(mean);
    out.low.push(mean - half);
    out.high.push(mean + half);
  }
  return out;
}

/** The next n values of an x column after its last: dates a step (a month, or the last gap) apart, numbers too, or +1, +2… */
function nextCategories(ctx, column, keys, n) {
  const kind = ctx.kind(column);
  const out = [];
  let j;
  if (kind === 'date' || kind === 'datetime') {
    const dates = keys.map(parseDate).filter(Boolean);
    if (dates.length >= 2) {
      const last = dates[dates.length - 1];
      const monthly = dates.every(function (d) { return d.getUTCDate() === 1 && !d.getUTCHours() && !d.getUTCMinutes(); });
      const step = last.getTime() - dates[dates.length - 2].getTime();
      for (j = 1; j <= n; j++) {
        const d = monthly ? new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + j, 1)) : new Date(last.getTime() + step * j);
        const iso = d.toISOString();
        out.push(kind === 'date' ? iso.slice(0, 10) : iso.slice(0, 10) + ' ' + iso.slice(11, 19));
      }
      return out;
    }
  }
  if (kind === 'number' && keys.length >= 2) {
    const a = ctx.toNumber(keys[keys.length - 2]);
    const b = ctx.toNumber(keys[keys.length - 1]);
    if (a !== null && b !== null && b !== a) {
      for (j = 1; j <= n; j++) out.push(String(b + (b - a) * j));
      return out;
    }
  }
  for (j = 1; j <= n; j++) out.push('+' + j);
  return out;
}

/** Two values added up, an empty one counting as nothing; both empty stay empty. */
function plus(a, b) {
  if (a === null || a === undefined) return b;
  return b === null ? a : a + b;
}

define('pt-line-chart', {
  charts: true,
  render: function (ctx) {
    const table = ctx.data();
    const x = ctx.attr('x');
    let ys = ctx.list('y');
    const split = ctx.attr('series');
    let labels = ctx.list('labels');
    let format = ctx.attr('format');
    // choices="spend:Spend:eur, clicks:Clicks:int": a switch picks which column is drawn.
    const known = columnSet(table);
    const choices = ctx.list('choices').map(function (item) {
      const parts = item.split(':');
      const choice = { column: parts[0].trim(), label: (parts[1] || parts[0]).trim(), format: parts.slice(2).join(':').trim() || format };
      checkColumn(ctx, known, 'choices', choice.column);
      if (choice.format) checkFormat(ctx, known, 'choices', choice.format);
      return choice;
    });
    addTitle(ctx);
    if (!table.rows.length) return empty(ctx);
    let current = null;
    if (choices.length) {
      const wanted = chosenMeasure.get(ctx.el) || ys[0];
      current = choices.filter(function (c) { return c.column === wanted; })[0] || choices[0];
      const bar = document.createElement('div');
      bar.className = 'pt-switch';
      bar.setAttribute('role', 'group');
      choices.forEach(function (choice) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = choice.label;
        b.setAttribute('aria-pressed', String(choice === current));
        b.addEventListener('click', function () {
          if (choice === current) return;
          current = choice;
          chosenMeasure.set(ctx.el, choice.column);
          Array.prototype.forEach.call(bar.children, function (child) { child.setAttribute('aria-pressed', String(child === b)); });
          draw();
        });
        bar.appendChild(b);
      });
      ctx.el.appendChild(bar);
    }
    const chart = startChart(ctx);
    if (!chart) return;
    function draw() {
      if (current) {
        ys = [current.column];
        format = current.format;
        labels = [current.label];
      }
      drawLines();
    }
    let mixedNote = null;
    let forecastNote = null;
    /** Whether the lines were last named at their ends: drawn again when the room crosses the line. */
    let directDrawn = null;
    ctx.onResize(function () {
      if (directDrawn === null) return;
      const room = widthOf(chart) >= 420;
      if (room !== directDrawn) drawLines();
    });
    function drawLines() {
    const c = ctx.theme.color;
    // A measure in several currencies is not drawn on one scale.
    const fixed = fixFormat(ctx, format, table.rows);
    if (mixedNote) mixedNote.remove();
    mixedNote = null;
    if (fixed === null) {
      chart.clear();
      mixedNote = document.createElement('div');
      mixedNote.className = 'pt-notice';
      mixedNote.setAttribute('role', 'note');
      mixedNote.textContent = ctx.t('money.mixedChart');
      ctx.el.appendChild(mixedNote);
      describe(ctx, chart, 'chart.line', [], [], format);
      return;
    }
    format = fixed;
    // Keyed by data values: Maps, so a category called "constructor" or "__proto__" is just a category.
    // Dates and numbers in their order, whatever order the rows came in (a GROUP BY without ORDER BY,
    // or one line after another in long format); an empty x is "–", after the rest.
    const keyOf = function (r) { return nameOf(r[x]); };
    let categories = [];
    const index = new Map();
    inOrder(ctx, x, table.rows).forEach(function (r) {
      const key = keyOf(r);
      if (!index.has(key)) {
        index.set(key, categories.length);
        categories.push(key);
      }
    });
    const lines = [];
    if (split) {
      const y = ys[0];
      const totals = new Map();
      const values = new Map();
      table.rows.forEach(function (r) {
        const name = r[split] === null || r[split] === undefined || r[split] === '' ? '–' : String(r[split]);
        let line = values.get(name);
        if (!line) {
          line = categories.map(function () { return null; });
          values.set(name, line);
          totals.set(name, 0);
        }
        const v = ctx.toNumber(r[y]);
        const i = index.get(keyOf(r));
        line[i] = (line[i] || 0) + (v || 0);
        totals.set(name, totals.get(name) + (v || 0));
      });
      const names = Array.from(values.keys()).sort(function (a, b) { return totals.get(b) - totals.get(a); });
      const keep = names.length > MAX_LINES ? names.slice(0, MAX_LINES - 1) : names;
      keep.forEach(function (name) { lines.push({ name: name, data: values.get(name) }); });
      if (names.length > keep.length) {
        const other = categories.map(function () { return 0; });
        names.slice(keep.length).forEach(function (name) {
          values.get(name).forEach(function (v, i) { other[i] += v || 0; });
        });
        lines.push({ name: ctx.t('chart.other'), data: other });
      }
    } else {
      // dashed="previous": columns drawn as dashed lines, such as the same days of the period before.
      const dashed = new Set(ctx.list('dashed'));
      // Rows with the same x add up, as they do split into lines: data not added up first still shows its totals.
      ys.forEach(function (col, n) {
        const data = categories.map(function () { return null; });
        table.rows.forEach(function (r) {
          const i = index.get(keyOf(r));
          data[i] = plus(data[i], ctx.toNumber(r[col]));
        });
        lines.push({ name: labels[n] || col, data: data, dashed: dashed.has(col) });
      });
    }
    // forecast="6": one line carried that many points on by a straight line through it, with a band.
    let ahead = null;
    let aheadFrom = -1;
    const steps = Math.min(60, Math.round(ctx.number('forecast', 0)));
    if (forecastNote) forecastNote.remove();
    forecastNote = null;
    // scenarios="Low:1%, Base:3%, High:6%": the line carried on from its last value, growing by each share a point.
    const scenarios = scenariosOf(ctx);
    let growth = null;
    if (scenarios.length && lines.length === 1 && !lines[0].dashed) {
      let lastAt = -1;
      lines[0].data.forEach(function (v, i) { if (v !== null && v !== undefined) lastAt = i; });
      if (lastAt >= 0) {
        const horizon = steps > 0 ? steps : 6;
        const added = nextCategories(ctx, x, categories, horizon);
        const from0 = lines[0].data[lastAt];
        categories = categories.concat(added);
        lines[0].data = lines[0].data.concat(added.map(function () { return null; }));
        growth = {
          from: lastAt,
          lines: scenarios.map(function (s) {
            return { name: s.name, rate: s.rate, data: categories.map(function (_, i) { return i < lastAt ? null : from0 * Math.pow(1 + s.rate, i - lastAt); }) };
          }),
        };
      }
    } else if (steps > 0 && lines.length === 1 && !lines[0].dashed) {
      ahead = ctx.attr('forecast-by') === 'weekday' ? weekdayForecastOf(ctx, x, categories, lines[0].data, steps) : forecastOf(lines[0].data, steps);
      if (ahead) {
        aheadFrom = categories.length - 1;
        const more = nextCategories(ctx, x, categories, steps);
        categories = categories.concat(more);
        lines[0].data = lines[0].data.concat(more.map(function () { return null; }));
      }
    }
    // Two to four lines are named at their ends, when there is room; then the legend would only repeat them.
    const direct = lines.length >= 2 && lines.length <= 4 && widthOf(chart) >= 420;
    const endRoom = Math.min(120, Math.max(40, longest(lines.map(function (l) { return l.name; })) * 6.5 + 12));
    const solid = lines.filter(function (l) { return !l.dashed; });
    const area = ctx.bool('area', false) && solid.length === 1;
    // One line against what it is compared with: the line in the page's accent, a lone dashed one in grey.
    const against = solid.length === 1 && lines.length > 1;
    const dashedCount = lines.length - solid.length;
    const colorOf = function (line) {
      if (!against) return undefined;
      if (!line.dashed) return ctx.theme.single || ctx.theme.series[0];
      return dashedCount === 1 ? c.muted : undefined;
    };
    const dateLabel = dateLabels(ctx, x, categories);
    const labelAt = function (i) { return dateLabel ? dateLabel(categories[i]) : categories[i]; };
    const option = baseOption(ctx);
    if (lines.length === 1) option.color = [ctx.theme.single || ctx.theme.series[0]];
    option.xAxis = {
      type: 'category',
      data: categories.map(chartText),
      boundaryGap: false,
      axisLine: { lineStyle: { color: c.line } },
      axisTick: { show: false },
      axisLabel: { color: c.muted, hideOverlap: true, formatter: dateLabel || undefined },
    };
    if (dateLabel) option.xAxis.axisPointer = { label: { formatter: function (p) { return dateLabel(p.value); } } };
    option.yAxis = {
      type: 'value',
      axisLabel: { formatter: axisFormat(ctx, format), color: c.muted, hideOverlap: true },
      splitLine: { lineStyle: { color: c.line } },
    };
    option.series = lines.map(function (line) {
      // A line needs two points: a lone point is drawn as a dot, or nothing would show.
      const points = line.data.filter(function (v) { return v !== null && v !== undefined; }).length;
      return {
        name: chartText(line.name),
        type: 'line',
        data: line.data,
        color: colorOf(line),
        showSymbol: points < 2,
        symbolSize: 8,
        lineStyle: line.dashed ? { width: 1.5, type: 'dashed' } : { width: 2 },
        emphasis: { focus: 'series' },
        areaStyle: area && !line.dashed ? { opacity: 0.12 } : undefined,
        endLabel: direct ? { show: true, formatter: '{a}', color: c.ink, fontSize: 11, width: endRoom - 8, overflow: 'truncate' } : undefined,
        labelLayout: direct ? { moveOverlap: 'shiftY' } : undefined,
      };
    });
    option.tooltip.trigger = 'axis';
    option.tooltip.axisPointer = { type: 'line', lineStyle: { color: c.muted, type: 'dashed' } };
    option.tooltip.valueFormatter = function (v) { return ctx.format(v, format); };
    let described = lines;
    if (growth) {
      // Each scenario dashed, in a colour of its own, named at its end.
      const palette = seriesColors(ctx, growth.lines.length + 1, true);
      const room = Math.min(120, Math.max(40, longest(growth.lines.map(function (g) { return g.name; })) * 6.5 + 12));
      growth.lines.forEach(function (g, i) {
        option.series.push({
          name: chartText(g.name),
          type: 'line',
          data: g.data,
          color: palette[i + 1],
          showSymbol: false,
          lineStyle: { width: 1.75, type: 'dashed' },
          endLabel: { show: true, formatter: '{a}', color: c.ink, fontSize: 11, width: room - 8, overflow: 'truncate' },
          labelLayout: { moveOverlap: 'shiftY' },
        });
      });
      option.grid.right = Math.max(option.grid.right || 0, room);
      described = lines.concat(growth.lines);
      // When each one gets to the target, if the page has one: else, how they were made.
      const goal = ctx.number('target', NaN);
      const words = growth.lines.map(function (g) {
        if (!Number.isFinite(goal)) return g.name + ' ' + (g.rate > 0 ? '+' : '') + ctx.format(g.rate, 'ratio');
        const start = g.data[growth.from];
        const up = goal >= start;
        let at = -1;
        for (let i = growth.from; i < g.data.length; i++) {
          if (up ? g.data[i] >= goal : g.data[i] <= goal) {
            at = i;
            break;
          }
        }
        return at >= 0
          ? ctx.t('scenario.reaches', { name: g.name, at: labelAt(at) })
          : ctx.t('scenario.misses', { name: g.name, at: labelAt(g.data.length - 1) });
      });
      forecastNote = make('div', 'pt-chart-note pt-scenarios', Number.isFinite(goal)
        ? words.join(' ')
        : ctx.t('scenario.note', { list: words.join(', ') }));
      ctx.el.appendChild(forecastNote);
    }
    // The forecast's upper band, read again below for the target's range.
    let high = null;
    if (ahead) {
      // From the last point: the forecast dashed, and its band as a shade stacked on its low end.
      let start = lines[0].data[aheadFrom];
      if (start === null || start === undefined) start = ahead.atLast;
      const from = function (first, values) {
        const out = categories.map(function () { return null; });
        [first].concat(values).forEach(function (v, j) { out[aheadFrom + j] = v; });
        return out;
      };
      const forecast = from(start, ahead.values);
      const low = from(start, ahead.low);
      high = from(start, ahead.high);
      const accent = ctx.theme.single || ctx.theme.series[0];
      const forecastName = ctx.t('forecast.name');
      option.series.push(
        { name: chartText(forecastName), type: 'line', data: forecast, color: accent, showSymbol: false, lineStyle: { width: 2, type: 'dashed' }, z: 3 },
        { name: '', type: 'line', data: low, stack: 'band', showSymbol: false, lineStyle: { opacity: 0 }, silent: true },
        {
          name: '',
          type: 'line',
          data: high.map(function (h, i) { return h === null ? null : h - low[i]; }),
          stack: 'band',
          showSymbol: false,
          lineStyle: { opacity: 0 },
          areaStyle: { color: accent, opacity: 0.14 },
          silent: true,
        },
      );
      // The tooltip says the forecast with its range, never the band's pieces.
      option.tooltip.valueFormatter = undefined;
      option.tooltip.formatter = function (ps) {
        const i = ps[0].dataIndex;
        let out = esc(labelAt(i));
        const v = lines[0].data[i];
        if (v !== null && v !== undefined) out += '<br>' + esc(lines[0].name + ': ' + ctx.format(v, format));
        if (i > aheadFrom && forecast[i] !== null) {
          out += '<br>' + esc(forecastName + ': ' + ctx.format(forecast[i], format) + ' (' + ctx.format(low[i], format) + ' – ' + ctx.format(high[i], format) + ')');
        }
        return out;
      };
      described = lines.concat([{ name: forecastName, data: forecast }]);
      forecastNote = make('div', 'pt-chart-note', ahead.weeks
        ? ctx.t('forecast.noteWeekday', { n: ctx.format(ahead.weeks, 'int') })
        : ctx.t('forecast.note', { n: ctx.format(ahead.points, 'int') }));
      ctx.el.appendChild(forecastNote);
    }
    if (lines.length > 1 && !direct) {
      option.legend = legend(ctx);
      option.grid.top = 36;
    }
    if (direct) option.grid.right = endRoom;
    // target="…": a line across at a goal or a limit, in the measure shown.
    // The axis reaches the target over everything drawn: the line, its forecast and band, or its scenarios.
    const mark = chartTarget(ctx, option.yAxis, format, false, [].concat.apply(ahead ? high.slice() : [], described.map(function (l) { return l.data; })));
    if (mark && option.series.length) option.series[0].markLine = mark;
    // events="on": the team's launches, incidents, campaigns and holidays on the days they happened.
    markEvents(ctx, chart, option, eventPlaces(ctx, x, categories, eventsWanted(ctx)), false);
    chart.setOption(option, true);
    // Only two to four lines can be named at their ends; for the others the room changes nothing.
    directDrawn = lines.length >= 2 && lines.length <= 4 ? direct : null;
    describe(ctx, chart, 'chart.line', categories.map(function (_, i) { return labelAt(i); }), described, format);
    saidTarget(ctx, chart, format);
    // The row a point stands for; rows with the same x stand as one, with the sums the line draws.
    const byCategory = new Map();
    if (!split) {
      table.rows.forEach(function (r) {
        const key = keyOf(r);
        const seen = byCategory.get(key);
        if (!seen) {
          byCategory.set(key, r);
          return;
        }
        const sum = Object.assign({}, seen);
        ys.forEach(function (col) { sum[col] = plus(ctx.toNumber(seen[col]), ctx.toNumber(r[col])); });
        byCategory.set(key, sum);
      });
    }
    pointsOnHover(ctx, chart, 'x', function (i) {
      const key = categories[i];
      if (key === undefined) return null;
      return { label: labelAt(i), column: ys.join(','), row: byCategory.get(key) };
    });
    }
    draw();
    truncatedNote(ctx, table);
    return function () { chart.dispose(); };
  },
});
