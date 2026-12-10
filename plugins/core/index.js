/*
 * Core components: pt-kpi, pt-bar-chart, pt-line-chart, pt-table, pt-tree,
 * pt-combo-chart, pt-sparkline, pt-progress, pt-pivot, pt-treemap, pt-sankey,
 * pt-scatter, pt-histogram, pt-heatmap, pt-calendar, pt-timeline, pt-profile,
 * pt-leaderboard, pt-breakdown, pt-dumbbell, pt-waterfall, pt-feed, pt-status,
 * pt-cohort, pt-boxplot, pt-pace, pt-board, pt-metric-list, pt-diverging, pt-abtest
 * and pt-month.
 * Runs inside the sandboxed dashboard frame and uses the same plugin
 * contract as any other plugin: window.platform.defineComponent(tag, { render(ctx) }).
 */
(function () {
  'use strict';

  var platform = window.platform;
  if (!platform) return;

  var lastId = 0;

  /** The component's title, with an id a table can be labelled by. */
  function addTitle(ctx) {
    var text = ctx.attr('title');
    if (!text) return null;
    var h = document.createElement('div');
    h.className = 'pt-component-title';
    h.id = 'pt-title-' + ++lastId;
    h.textContent = text;
    ctx.el.appendChild(h);
    return h;
  }

  function reducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /** A money format may read each row's currency; older frames only know plain formats. */
  function fixFormat(ctx, format, rows) {
    return ctx.resolveFormat ? ctx.resolveFormat(format, rows) : format;
  }

  function currenciesOf(ctx, format, rows) {
    return ctx.currencies ? ctx.currencies(format, rows) : [];
  }

  /** Amounts in several currencies are never drawn on one scale: said as information, not as a failure. */
  function mixedCurrencies(ctx) {
    var box = document.createElement('div');
    box.className = 'pt-notice';
    box.setAttribute('role', 'note');
    box.textContent = ctx.t('money.mixedChart');
    ctx.el.appendChild(box);
  }

  function empty(ctx, message) {
    var p = document.createElement('div');
    p.className = 'pt-empty';
    p.textContent = message || ctx.t('data.empty');
    ctx.el.appendChild(p);
  }

  /**
   * The data source was cut off. Shown rows say how many they are; figures that
   * combine rows (sums, averages, counts) say they are computed from part of the data.
   * The style sheet puts a warning sign before it, so it is never colour alone.
   */
  function truncatedNote(ctx, table, combines, tag) {
    if (!table || !table.truncated) return null;
    var p = document.createElement(tag || 'div');
    p.className = 'pt-truncated';
    p.setAttribute('role', 'note');
    p.textContent = ctx.t(combines ? 'data.truncatedTotal' : 'data.truncated', { n: ctx.format(table.rows.length, 'int') });
    if (!tag) ctx.el.appendChild(p);
    return p;
  }

  /**
   * Text attributes (formats, choices, ratios, compare…) are only checked for
   * length before saving: a wrong column or format there is said clearly here,
   * and the frame shows it in the component's error box, instead of a blank.
   */
  function fail(ctx, key, vars) {
    throw new Error(ctx.t(key, vars));
  }

  function columnSet(table) {
    var set = new Set();
    table.columns.forEach(function (c) { set.add(c.name); });
    return set;
  }

  function checkColumn(ctx, known, attribute, column) {
    if (!known.has(column)) fail(ctx, 'attr.column', { attribute: attribute, column: column });
  }

  /**
   * The attributes of each component that name columns of its data, as plugin.json
   * declares them (a test keeps the two alike). The server checks them when a page is
   * saved; a column renamed or dropped in the dataset since then is said here, in the
   * component's place, rather than drawn as a chart with nothing in it. pt-table is
   * left out: its columns may name ratios it computes, and it checks its own.
   */
  var COLUMN_ATTRIBUTES = {
    'pt-kpi': ['value', 'compare', 'compare-value'],
    'pt-bar-chart': ['x', 'y'],
    'pt-line-chart': ['x', 'y', 'series', 'dashed'],
    'pt-tree': ['levels', 'value'],
    'pt-combo-chart': ['x', 'bars', 'lines'],
    'pt-sparkline': ['x', 'y'],
    'pt-progress': ['value', 'goal', 'by'],
    'pt-pivot': ['rows', 'columns', 'value'],
    'pt-treemap': ['group', 'value', 'parent'],
    'pt-sankey': ['from', 'to', 'value'],
    'pt-scatter': ['x', 'y', 'label', 'series', 'size'],
    'pt-histogram': ['value'],
    'pt-heatmap': ['x', 'y', 'value'],
    'pt-calendar': ['date', 'value'],
    'pt-timeline': ['person', 'start', 'end', 'label', 'status', 'progress'],
    'pt-profile': ['name', 'subtitle', 'fields'],
    'pt-leaderboard': ['name', 'value', 'subtitle', 'compare', 'fields'],
    'pt-breakdown': ['group', 'value'],
    'pt-dumbbell': ['name', 'from', 'to'],
    'pt-waterfall': ['x', 'value'],
    'pt-feed': ['text', 'time', 'detail', 'who', 'status', 'value'],
    'pt-status': ['name', 'date', 'status'],
    'pt-cohort': ['cohort', 'period', 'value'],
    'pt-boxplot': ['value', 'group'],
    'pt-pace': ['x', 'value', 'goal'],
    'pt-board': ['stage', 'name', 'subtitle', 'value', 'who', 'status', 'age'],
    'pt-metric-list': ['metric', 'value', 'x', 'previous'],
    'pt-diverging': ['name', 'value'],
    'pt-abtest': ['variant', 'visitors', 'conversions', 'mean', 'sd'],
    'pt-month': ['date', 'text', 'end', 'status'],
  };

  /**
   * Registers a component whose column attributes are checked against its data before it draws.
   * @param {string} tag
   * @param {import('../../src/shared/component-context').ComponentImpl} impl
   */
  function define(tag, impl) {
    var attributes = COLUMN_ATTRIBUTES[tag] || [];
    platform.defineComponent(tag, {
      render: function (ctx) {
        var table = ctx.data();
        if (table && !table.error && attributes.length) {
          var known = columnSet(table);
          attributes.forEach(function (attribute) {
            ctx.list(attribute).forEach(function (column) { checkColumn(ctx, known, attribute, column); });
          });
        }
        return impl.render(ctx);
      },
    });
  }

  /** A format the platform knows, whose currency column (money:currency) is in the data. */
  function checkFormat(ctx, known, attribute, format) {
    if (!ctx.isFormat(format)) fail(ctx, 'attr.format', { attribute: attribute, format: format });
    var m = /^money0?\s*:\s*([^:]+)$/.exec(format);
    if (m && !/^[A-Z]+$/.test(m[1].trim())) checkColumn(ctx, known, attribute, m[1].trim().split('.').pop());
  }

  /** "a:b, c:d" -> [["a","b"],["c","d"]]; a lone "a" pairs with itself. */
  function pairs(list) {
    return list.map(function (item) {
      var i = item.indexOf(':');
      return i > 0 ? [item.slice(0, i).trim(), item.slice(i + 1).trim()] : [item.trim(), item.trim()];
    });
  }

  /** Makes an element open a detail list on click or with the keyboard. */
  /** The smallest a figure is written in full; below it, it is written in its short form ($1.2M). */
  var FIGURE_FULL_FLOOR = 22;
  /** The smallest a figure gets at all. */
  var FIGURE_FLOOR = 18;

  /**
   * The size at which `number` fits its box, from its style sheet size down to
   * `floor` (or the floor itself when even that is too wide), written in it.
   */
  function shrinkToFit(number, floor) {
    number.style.fontSize = '';
    var room = number.clientWidth;
    var size = parseFloat(getComputedStyle(number).fontSize) || 28;
    if (!room || number.scrollWidth <= room) return size;
    var fitted = Math.max(floor, Math.floor((size * room) / number.scrollWidth));
    number.style.fontSize = fitted + 'px';
    return fitted;
  }

  /**
   * The figures in a row of cards (class="kpis") at one size, the smallest any
   * of them needs, so the row reads evenly.
   */
  function evenRow(number) {
    var row = number.closest('.kpis');
    if (!row) return;
    var figures = Array.prototype.slice.call(row.querySelectorAll('.kpi-value[data-fit]'));
    var smallest = Math.min.apply(null, figures.map(function (f) { return Number(f.getAttribute('data-fit')); }));
    figures.forEach(function (f) { f.style.fontSize = smallest + 'px'; });
  }

  /**
   * A figure as large as its card lets it be: at the page's size when it fits;
   * else smaller, down to FIGURE_FULL_FLOOR; else in its short form ($1.2M),
   * down to FIGURE_FLOOR. Never on two lines, never over the next card, and in a
   * row of cards at the size of the row. Shortened, the exact value stays in its
   * title and is what screen readers hear. Measured again when the card's width
   * changes.
   */
  function fitFigure(ctx, number, value, format, rows) {
    var full = ctx.format(value, format, rows);
    var hint = number.title;
    var fit = function () {
      number.textContent = full;
      number.title = hint;
      var size = shrinkToFit(number, FIGURE_FULL_FLOOR);
      var short = number.scrollWidth > number.clientWidth && Boolean(ctx.compact);
      if (short) {
        var shown = document.createElement('span');
        shown.setAttribute('aria-hidden', 'true');
        shown.textContent = ctx.compact(value, format, rows);
        var spoken = document.createElement('span');
        spoken.className = 'pt-sr-only';
        spoken.textContent = full;
        number.textContent = '';
        number.appendChild(shown);
        number.appendChild(spoken);
        size = shrinkToFit(number, FIGURE_FLOOR);
      }
      if (short || number.style.fontSize) number.title = hint ? full + ' · ' + hint : full;
      number.setAttribute('data-fit', String(size));
      evenRow(number);
    };
    fit();
    ctx.onResize(fit);
  }

  /**
   * A cell of an editable table: a button that turns into a box with the value as it is in the data. Enter or
   * leaving the box saves it (ctx.saveEdit; the page is then drawn again with the data as it is now), Escape
   * puts the cell back. While it saves the cell says so; when it cannot, the reason stays beside the box.
   */
  /** The cell someone is typing in, so that drawing the page again (its data came) does not lose what they typed. */
  var typing = null;

  function editableCell(ctx, td, name, column, label, row, key, kind) {
    var raw = row[column] === null || row[column] === undefined ? '' : String(row[column]);
    var id = JSON.stringify([name, key, column]);
    // The cell stays a cell of the table for screen readers; the button is inside it, with what it shows.
    var button = document.createElement('span');
    button.className = 'pt-edit-value';
    button.setAttribute('role', 'button');
    button.tabIndex = 0;
    while (td.firstChild) button.appendChild(td.firstChild);
    function describe() { button.setAttribute('aria-label', ctx.t('edit.cell', { column: label, value: raw || '—' })); }
    describe();
    td.classList.add('pt-editable');
    td.appendChild(button);
    function open(typed) {
      if (td.querySelector('input')) return;
      var input = document.createElement('input');
      input.className = 'pt-edit-input';
      input.type = kind === 'date' ? 'date' : 'text';
      if (kind === 'number') input.inputMode = 'decimal';
      input.value = typed !== undefined ? typed : kind === 'date' ? raw.slice(0, 10) : raw;
      typing = { id: id, value: input.value };
      input.addEventListener('input', function () {
        if (typing && typing.id === id) typing.value = input.value;
      });
      input.setAttribute('aria-label', label);
      var note = document.createElement('span');
      note.className = 'pt-edit-note';
      note.setAttribute('role', 'status');
      td.replaceChildren(input, note);
      input.focus();
      if (typed === undefined) input.select();
      var done = false;
      function leave() {
        if (typing && typing.id === id) typing = null;
      }
      function back() {
        done = true;
        leave();
        td.replaceChildren(button);
        button.focus();
      }
      function save() {
        if (done) return;
        var value = input.value.trim();
        if (value === raw) return back();
        done = true;
        leave();
        input.disabled = true;
        td.setAttribute('aria-busy', 'true');
        note.textContent = ctx.t('edit.saving');
        var values = {};
        values[column] = value;
        ctx.saveEdit(name, key, values).then(
          function () {
            // Saved: the cell shows what was typed until the page's data comes again.
            raw = value;
            button.replaceChildren(document.createTextNode(value || '–'));
            describe();
            td.removeAttribute('aria-busy');
            back();
          },
          function (err) {
            done = false;
            input.disabled = false;
            td.removeAttribute('aria-busy');
            note.textContent = err && err.message ? err.message : ctx.t('edit.failed');
            note.classList.add('bad');
            input.focus();
          },
        );
      }
      input.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          save();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          back();
        }
      });
      // Leaving the box saves it; the box taken away with the page drawn again does not.
      input.addEventListener('blur', function () {
        setTimeout(function () { if (!done && input.isConnected) save(); }, 0);
      });
      input.addEventListener('click', function (e) { e.stopPropagation(); });
    }
    // The whole cell opens it, not only its text.
    td.addEventListener('click', function (e) {
      e.stopPropagation();
      open();
    });
    button.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
    // The page was drawn again while someone typed here: the box opens again with what they typed.
    if (typing && typing.id === id) {
      var again = typing.value;
      setTimeout(function () { if (td.isConnected) open(again); }, 0);
    }
  }

  /** Makes an element set the page's filters (and open a tab) on click or with the keyboard. */
  function linkable(ctx, el, open) {
    el.classList.add('pt-filter-link');
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.title = ctx.t('link.hint');
    el.addEventListener('click', function (e) {
      e.stopPropagation();
      open();
    });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  }

  /** click-filters (filter:column pairs) and click-tab: what a click on a row sets, or null when nothing. */
  function clickOf(ctx, known) {
    var set = pairs(ctx.list('click-filters'));
    var tab = ctx.attr('click-tab') || undefined;
    if ((!set.length && !tab) || !ctx.setFilters) return null;
    set.forEach(function (p) { checkColumn(ctx, known, 'click-filters', p[1]); });
    return function (r) {
      var values = {};
      set.forEach(function (p) { values[p[0]] = r[p[1]]; });
      ctx.setFilters(values, tab);
    };
  }

  function drillable(ctx, el, open) {
    el.classList.add('pt-drill');
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.title = ctx.t('drill.hint');
    el.addEventListener('click', function (e) {
      e.stopPropagation();
      open();
    });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  }

  /**
   * Change against the previous period. The arrow follows the change; the
   * colour says whether it is better (better="up" or "down"), and so does a
   * sign after it (✓ better, ⚠ worse), for whoever cannot tell the colours
   * apart; changes under 5 %, or with better="none", stay grey. Screen readers
   * hear it in words: "Up 12.0 % vs previous period, worse".
   */
  function delta(ctx, current, previous, better, format, rows, versus, mode) {
    var cur = ctx.toNumber(current);
    var prev = ctx.toNumber(previous);
    // change="points": a rate's change in percentage points (8.5 % → 9.8 % is +1.3 points, not +15.3 %).
    // Only for rates: points of an amount mean nothing.
    var points = mode === 'points' && /^(pct|ratio)$/.test(format || '');
    if (cur === null || prev === null || (prev === 0 && !points)) return null;
    // What the change is against: the previous period, or (a trend) its first point.
    var against = versus || ctx.t('kpi.previous');
    var diff = (cur - prev) * (format === 'ratio' ? 100 : 1);
    var change = points ? diff : (cur - prev) / Math.abs(prev);
    // Whether it is a change worth a colour: 5 % of what it was, also when written in points.
    var notable = prev === 0 ? cur !== 0 : Math.abs((cur - prev) / prev) >= 0.05;
    var tone = 'flat';
    if ((better === 'up' || better === 'down') && notable) tone = (change > 0) === (better === 'up') ? 'good' : 'bad';
    var pct = points ? ctx.t('delta.points', { value: ctx.format(Math.abs(diff), 'dec1') }) : ctx.format(Math.abs(change), 'ratio');
    var span = document.createElement('span');
    span.className = 'pt-delta ' + tone;
    span.textContent = (change > 0 ? '▲ ' : change < 0 ? '▼ ' : '') + pct + (tone === 'good' ? ' ✓' : tone === 'bad' ? ' ⚠︎' : '');
    var said = change > 0 ? ctx.t('delta.up', { value: pct }) : change < 0 ? ctx.t('delta.down', { value: pct }) : ctx.t('delta.same');
    var prevText = ctx.format(prev, format, rows);
    // The value it is compared with is read out too, as a mouse reads it in the title.
    said += ' ' + against + ' (' + prevText + ')';
    if (tone !== 'flat') said += ', ' + ctx.t(tone === 'good' ? 'delta.better' : 'delta.worse');
    span.setAttribute('role', 'img');
    span.setAttribute('aria-label', said);
    span.title = against + ': ' + prevText;
    span.dataset.was = prevText;
    return span;
  }

  /**
   * Under a figure's change, what it is compared with, for touch screens (a mouse reads it in the change's
   * title; screen readers in its label, so this line is not read twice).
   */
  function comparedWith(ctx, change) {
    var was = document.createElement('span');
    was.className = 'pt-delta-was';
    was.setAttribute('aria-hidden', 'true');
    // The line above already says what it is compared with: this one gives the value.
    was.textContent = ctx.t('delta.was', { value: change.dataset.was });
    return was;
  }

  /** A date or date-time as written (2026-11-05, 2026-11-05 14:30:00), read as UTC so it is shown as written. */
  function parseDate(value) {
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(value));
    if (!m) return null;
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
    return Number.isNaN(d.getTime()) ? null : d;
  }

  var YEAR_MS = 365 * 86400000;

  /**
   * Labels for a date axis, chosen from its values: day and month; the time when
   * date-times are not all at midnight; a short year when the values cover a
   * year or more; month and year when every value is the first of a month.
   * Null when the column does not hold dates.
   */
  function dateLabels(ctx, column, values) {
    var kind = ctx.kind(column);
    if (kind !== 'date' && kind !== 'datetime') return null;
    var min = Infinity;
    var max = -Infinity;
    var distinct = new Set();
    var withTime = false;
    var firsts = true;
    values.forEach(function (v) {
      var d = parseDate(v);
      if (!d) return;
      var t = d.getTime();
      if (t < min) min = t;
      if (t > max) max = t;
      distinct.add(t);
      if (d.getUTCHours() || d.getUTCMinutes()) withTime = true;
      if (d.getUTCDate() !== 1) firsts = false;
    });
    if (!distinct.size) return null;
    withTime = withTime && kind === 'datetime';
    var monthly = !withTime && firsts && distinct.size > 1;
    /** @type {Intl.DateTimeFormatOptions} */
    var options = monthly ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' };
    if (!monthly && max - min >= YEAR_MS) options.year = '2-digit';
    if (withTime) {
      options.hour = '2-digit';
      options.minute = '2-digit';
    }
    options.timeZone = 'UTC';
    var f = new Intl.DateTimeFormat(ctx.locale, options);
    return function (value) {
      var d = parseDate(value);
      return d ? f.format(d) : String(value);
    };
  }

  /**
   * Axis labels: short ($15K, 1.2M), so the ticks keep even gaps instead of some being dropped for
   * room; percentages as the chosen format.
   */
  function axisFormat(ctx, format) {
    // Percentages and durations as the chosen format: a duration's axis reads 01:30:00, not 5.4K.
    if (/^(pct|ratio|hms)(:|$)/.test(format || '')) return function (v) { return ctx.format(v, format); };
    var money = /^(money0?|eur0?|usd)(:|$)/.test(format || '');
    if (money && ctx.compact) return function (v) { return ctx.compact(v, format); };
    var axis = money ? (format || '').replace(/^money(?=:|$)/, 'money0').replace(/^eur$/, 'eur0') : 'compact';
    return function (v) { return ctx.format(v, axis); };
  }

  /** A chart's drawing width, for choices that depend on the room it has. */
  function widthOf(chart) {
    return chart.getWidth() || chart.getDom().clientWidth || 600;
  }

  /** The chart's width as last drawn, rounded, to tell a real change of room from a tremor. */
  function width0(chart) {
    return Math.round(widthOf(chart));
  }

  /** Characters of the longest text, for room a label column needs. */
  function longest(texts) {
    return texts.reduce(function (m, t) { return Math.max(m, String(t).length); }, 0);
  }

  function baseOption(ctx) {
    var c = ctx.theme.color;
    return {
      animation: !reducedMotion(),
      animationDuration: 300,
      color: ctx.theme.series,
      textStyle: { fontFamily: ctx.theme.font, color: c.muted, fontSize: 12 },
      grid: { left: 4, right: 16, top: 16, bottom: 4, containLabel: true },
      tooltip: {
        backgroundColor: c.surface,
        borderColor: c.line,
        borderWidth: 1,
        padding: [8, 10],
        textStyle: { color: c.ink, fontFamily: ctx.theme.font, fontSize: 12 },
        extraCssText: 'border-radius:6px;box-shadow:0 6px 20px rgba(0,0,0,.14);',
      },
    };
  }

  function legend(ctx) {
    return {
      type: 'scroll',
      top: 0,
      left: 0,
      icon: 'roundRect',
      itemWidth: 10,
      itemHeight: 10,
      itemGap: 14,
      textStyle: { color: ctx.theme.color.ink, fontSize: 12 },
    };
  }

  /** Tells the frame which data point is under the pointer, so a person can select a bar or a day. */
  function pointsOnHover(ctx, chart, axis, pointAt) {
    if (!ctx.hover) return;
    chart.off('updateAxisPointer');
    chart.off('globalout');
    chart.on('updateAxisPointer', function (e) {
      var info = (e.axesInfo || []).filter(function (a) { return a.axisDim === axis; })[0];
      ctx.hover(info && typeof info.value === 'number' ? pointAt(info.value) : null);
    });
    chart.on('globalout', function () { ctx.hover(null); });
  }

  /**
   * The same for charts of single items (a cell, a day, a point, a bar of a timeline): the item under the
   * pointer, so a person can select it and ask about it. toPoint(params) gives { label, column, row } or null.
   */
  function itemsOnHover(ctx, chart, toPoint) {
    if (!ctx.hover) return;
    chart.off('mouseover');
    chart.off('globalout');
    chart.on('mouseover', function (p) { ctx.hover(p && p.data ? toPoint(p) : null); });
    chart.on('mouseout', function () { ctx.hover(null); });
    chart.on('globalout', function () { ctx.hover(null); });
  }

  /**
   * A text from the data, as ECharts gets it. ECharts measures texts with a cache
   * kept in a plain object keyed by the text: "__proto__" writes into every object
   * of the frame, and "constructor" or "toString" corrupt the cache, so that
   * every chart after it fails. Such a text gets an invisible word joiner: it
   * reads the same and is just another key.
   */
  function chartText(text) {
    var s = String(text);
    return Object.prototype.hasOwnProperty.call(Object.prototype, s) ? s + '⁠' : s;
  }

  function startChart(ctx, height) {
    var echarts = ctx.libs.echarts;
    if (!echarts) {
      ctx.showError(ctx.t('chart.unavailable'));
      return null;
    }
    var host = document.createElement('div');
    host.className = 'pt-chart';
    host.style.height = ctx.number('height', height || 280) + 'px';
    // A drawing says nothing to a screen reader: the chart is one image with a description (see describe).
    host.setAttribute('role', 'img');
    ctx.el.appendChild(host);
    var chart = echarts.init(host, null, { renderer: 'svg' });
    ctx.onResize(function () { chart.resize(); });
    return chart;
  }

  /**
   * The chart in words, for screen readers: what it is, its title, its extent and,
   * for each series (up to 8), its first, last, lowest and highest values.
   */
  function describe(ctx, chart, kind, labels, lines, format) {
    var title = ctx.attr('title');
    var parts = [ctx.t(kind) + (title ? ': ' + title : '')];
    if (labels.length === 1) {
      parts.push(ctx.t(kind === 'chart.line' ? 'chart.onePoint' : 'chart.oneCategory', { at: labels[0] }));
    } else if (labels.length) {
      parts.push(ctx.t(kind === 'chart.line' ? 'chart.points' : 'chart.categories', {
        n: ctx.format(labels.length, 'int'),
        from: labels[0],
        to: labels[labels.length - 1],
      }));
    }
    lines.slice(0, MAX_LINES).forEach(function (line) {
      var first = -1;
      var last = -1;
      var min = -1;
      var max = -1;
      line.data.forEach(function (v, i) {
        if (v === null || v === undefined) return;
        if (first < 0) first = i;
        last = i;
        if (min < 0 || v < line.data[min]) min = i;
        if (max < 0 || v > line.data[max]) max = i;
      });
      if (first < 0) return;
      // A series may be measured its own way (the lines of a combined chart, on their axis).
      var fmt = line.format || format;
      var at = function (i) { return ctx.format(line.data[i], fmt); };
      parts.push(ctx.t('chart.series', { name: line.name, first: at(first), last: at(last), min: at(min), minAt: labels[min], max: at(max), maxAt: labels[max] }));
    });
    chart.getDom().setAttribute('aria-label', parts.join('. ') + '.');
    dataView(ctx, chart, labels, lines, format);
  }

  /** Each chart's table and keys, kept with its drawing so a redraw (another measure) updates them. */
  var views = new WeakMap();
  var viewIds = 0;
  /** At most this many rows in a chart's table: a year of days fits. */
  var VIEW_ROWS = 400;

  /**
   * The chart's numbers for those who cannot use a drawing: a "Show the data as a table" link under it,
   * and the chart itself focusable, its points one by one with the arrow keys (the tooltip follows).
   */
  function dataView(ctx, chart, labels, lines, format) {
    var host = chart.getDom();
    var view = views.get(host);
    if (!view) {
      var bar = document.createElement('div');
      bar.className = 'pt-data-view';
      var toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'pt-link';
      var box = document.createElement('div');
      box.className = 'pt-data-table';
      box.id = 'pt-data-' + ++viewIds;
      box.hidden = true;
      toggle.setAttribute('aria-controls', box.id);
      bar.appendChild(toggle);
      host.insertAdjacentElement('afterend', bar);
      bar.insertAdjacentElement('afterend', box);
      view = { toggle: toggle, box: box, open: false, at: -1 };
      views.set(host, view);
      var label = function () {
        toggle.textContent = ctx.t(view.open ? 'chart.hideTable' : 'chart.showTable');
        toggle.setAttribute('aria-expanded', String(view.open));
      };
      toggle.addEventListener('click', function () {
        view.open = !view.open;
        label();
        fill(view);
      });
      label();
      host.tabIndex = 0;
      host.addEventListener('keydown', function (e) {
        var n = view.labels.length;
        if (!n) return;
        var next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? Math.min(n - 1, view.at + 1)
          : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? Math.max(0, view.at < 0 ? 0 : view.at - 1)
          : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
        if (e.key === 'Escape') {
          view.at = -1;
          chart.dispatchAction({ type: 'hideTip' });
          return;
        }
        if (next === null) return;
        e.preventDefault();
        view.at = next;
        chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: next });
      });
      host.addEventListener('blur', function () { chart.dispatchAction({ type: 'hideTip' }); });
    }
    view.labels = labels;
    view.lines = lines.slice(0, MAX_LINES);
    view.format = format;
    view.at = -1;
    function fill(v) {
      v.box.hidden = !v.open;
      v.box.textContent = '';
      if (!v.open) return;
      var table = document.createElement('table');
      table.className = 'pt-table';
      var caption = document.createElement('caption');
      caption.className = 'pt-sr-only';
      caption.textContent = ctx.attr('title') || ctx.t('table.name');
      table.appendChild(caption);
      var head = document.createElement('tr');
      [''].concat(v.lines.map(function (l) { return l.name; })).forEach(function (text, i) {
        var th = document.createElement('th');
        th.scope = 'col';
        th.textContent = text;
        if (i > 0) th.className = 'num';
        head.appendChild(th);
      });
      var thead = document.createElement('thead');
      thead.appendChild(head);
      table.appendChild(thead);
      var body = document.createElement('tbody');
      v.labels.slice(0, VIEW_ROWS).forEach(function (name, i) {
        var tr = document.createElement('tr');
        var th = document.createElement('th');
        th.scope = 'row';
        th.textContent = name;
        tr.appendChild(th);
        v.lines.forEach(function (l) {
          var td = document.createElement('td');
          td.className = 'num';
          var value = l.data[i];
          td.textContent = value === null || value === undefined ? '–' : ctx.format(value, l.format || v.format);
          tr.appendChild(td);
        });
        body.appendChild(tr);
      });
      table.appendChild(body);
      var frame = scrollable(ctx, table, null);
      v.box.appendChild(frame.frame);
      frame.update();
      if (v.labels.length > VIEW_ROWS) {
        var more = document.createElement('div');
        more.className = 'pt-chart-note';
        more.textContent = ctx.t('loop.capped', { n: ctx.format(VIEW_ROWS, 'int'), total: ctx.format(v.labels.length, 'int') });
        v.box.appendChild(more);
      }
    }
    if (view.open) fill(view);
  }

  // ---- pt-kpi -------------------------------------------------------------

  define('pt-kpi', {
    render: function (ctx) {
      var table = ctx.data();
      var column = ctx.attr('value');
      var agg = ctx.attr('aggregate') || 'first';
      var value = table ? ctx.aggregate(table.rows.map(function (r) { return r[column]; }), agg) : null;
      // The rows the figure covers: their currency, when the format reads it from a column.
      var covered = !table ? [] : agg === 'first' ? table.rows.slice(0, 1) : agg === 'last' ? table.rows.slice(-1) : table.rows;
      var card = document.createElement('div');
      card.className = 'kpi';
      var label = document.createElement('span');
      label.className = 'kpi-label';
      label.textContent = ctx.attr('label') || '';
      var number = document.createElement('span');
      var tone = ctx.attr('tone');
      number.className = 'kpi-value' + (tone === 'good' || tone === 'bad' || tone === 'warn' ? ' ' + tone : '');
      number.textContent = ctx.format(value, ctx.attr('format'), covered);
      // The tone is a colour and a sign (the style sheet's); screen readers hear it as a word after the label.
      if (tone === 'warn' || tone === 'bad' || tone === 'good') {
        var toneWord = document.createElement('span');
        toneWord.className = 'pt-sr-only';
        toneWord.textContent = ', ' + ctx.t('light.' + tone);
        label.appendChild(toneWord);
      }
      // With no rows, a dash alone would read as a broken card: it says why.
      var none = table && !table.rows.length;
      card.appendChild(label);
      card.appendChild(number);
      var drill = ctx.attr('drill');
      if (drill) {
        var set = Object.create(null);
        pairs(ctx.list('drill-set')).forEach(function (p) { set[p[0]] = p[1]; });
        drillable(ctx, number, function () { ctx.drill(drill, set, ctx.attr('label') || ''); });
      }
      var compareCol = ctx.attr('compare');
      var compareFormat = ctx.attr('compare-format') || ctx.attr('format');
      // A change between amounts that add up several currencies means nothing: none is shown.
      var mixed = currenciesOf(ctx, ctx.attr('format'), covered).length > 1 || currenciesOf(ctx, compareFormat, covered).length > 1;
      if (compareCol && table && !mixed) {
        var previous = ctx.aggregate(table.rows.map(function (r) { return r[compareCol]; }), agg);
        var cmpCol = ctx.attr('compare-value');
        var current = cmpCol ? ctx.aggregate(table.rows.map(function (r) { return r[cmpCol]; }), agg) : value;
        var d = delta(ctx, current, previous, ctx.attr('better') || 'none', compareFormat, covered, undefined, ctx.attr('change'));
        if (d) {
          var line = document.createElement('span');
          line.className = 'kpi-compare';
          line.appendChild(d);
          var vs = document.createElement('span');
          vs.textContent = ' ' + ctx.t('kpi.previous');
          // The change already says it in words.
          vs.setAttribute('aria-hidden', 'true');
          line.appendChild(vs);
          card.appendChild(line);
          card.appendChild(comparedWith(ctx, d));
        }
      }
      var noteText = ctx.attr('note');
      if (noteText) {
        var note = document.createElement('span');
        note.className = 'kpi-note';
        note.textContent = noteText;
        card.appendChild(note);
      }
      if (none) {
        var why = document.createElement('span');
        why.className = 'kpi-note';
        why.textContent = ctx.t('data.empty');
        card.appendChild(why);
      }
      // A sum (or average, count…) over a cut-off data source is not the whole figure.
      if (agg !== 'first') {
        var cut = truncatedNote(ctx, table, true, 'span');
        if (cut) card.appendChild(cut);
      }
      ctx.el.appendChild(card);
      fitFigure(ctx, number, value, ctx.attr('format'), covered);
    },
  });

  // ---- pt-bar-chart --------------------------------------------------------

  /** Categories a bar chart draws when the page sets no limit. */
  var BAR_LIMIT = 50;

  define('pt-bar-chart', {
    render: function (ctx) {
      var table = ctx.data();
      var x = ctx.attr('x');
      var ys = ctx.list('y');
      var labels = ctx.list('labels');
      var format = ctx.attr('format');
      var horizontal = ctx.attr('orientation') === 'horizontal';
      // percent: each category's bars as shares of the category, stacked to 100 %.
      var percent = ctx.bool('percent', false) && ys.length > 1;
      var stacked = ctx.bool('stacked', false) || percent;
      addTitle(ctx);
      // Without a sort, dates and numbers in their order; other categories as the rows come.
      var rows = inOrder(ctx, x, table.rows);
      var sort = ctx.attr('sort');
      if (sort === 'asc' || sort === 'desc') {
        rows.sort(function (a, b) {
          var d = (ctx.toNumber(a[ys[0]]) || 0) - (ctx.toNumber(b[ys[0]]) || 0);
          return sort === 'asc' ? d : -d;
        });
      }
      // Without a limit, a chart of thousands of categories would draw none legibly (and slowly).
      var limit = ctx.number('limit', 0);
      var allCategories = rows.length;
      var limited = limit <= 0 && rows.length > BAR_LIMIT;
      if (limit > 0) rows = rows.slice(0, limit);
      else if (limited) rows = rows.slice(0, BAR_LIMIT);
      if (!rows.length) return empty(ctx);
      format = fixFormat(ctx, format, rows);
      if (format === null) return mixedCurrencies(ctx);
      var chart = startChart(ctx);
      if (!chart) return;
      var c = ctx.theme.color;
      var dateLabel = dateLabels(ctx, x, rows.map(function (r) { return r[x]; }));
      var categories = rows.map(function (r) {
        var v = r[x];
        if (v === null || v === undefined || v === '') return '–';
        return dateLabel ? dateLabel(v) : String(v);
      });
      var showLabels = horizontal && ys.length === 1 && categories.length <= 15;
      var radius = horizontal ? [0, 2, 2, 0] : [2, 2, 0, 0];
      if (percent) {
        // Shares of a whole: a negative part has no meaning there.
        ys.forEach(function (col) {
          if (rows.some(function (r) { return (ctx.toNumber(r[col]) || 0) < 0; })) fail(ctx, 'chart.percentNegative', { column: labels[ys.indexOf(col)] || col });
        });
      }
      var totals = percent
        ? rows.map(function (r) { return ys.reduce(function (acc, col) { return acc + (ctx.toNumber(r[col]) || 0); }, 0); })
        : null;
      /** @type {any[]} ECharts series, each built here and some given a mark line after. */
      var series = ys.map(function (col, i) {
        var last = i === ys.length - 1;
        return {
          name: chartText(labels[i] || col),
          type: 'bar',
          stack: stacked ? 'total' : undefined,
          barMaxWidth: horizontal ? 22 : 28,
          barGap: '12%',
          barCategoryGap: '38%',
          data: rows.map(function (r, ri) {
            var v = ctx.toNumber(r[col]);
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
      var option = baseOption(ctx);
      if (series.length === 1) option.color = [ctx.theme.single || ctx.theme.series[0]];
      var valueAxis = {
        type: 'value',
        max: percent ? 1 : undefined,
        axisLabel: { formatter: percent ? function (v) { return ctx.format(v, 'ratio'); } : axisFormat(ctx, format), color: c.muted, hideOverlap: true },
        splitLine: { lineStyle: { color: c.line } },
      };
      var categoryAxis = {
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
        var width = widthOf(chart);
        if (horizontal) return { color: c.muted, hideOverlap: true, width: Math.round(Math.max(80, Math.min(180, width * 0.32))), overflow: 'truncate' };
        var band = (width - 56) / Math.max(1, categories.length);
        var chars = longest(categories);
        if (band >= chars * 6.5 + 8) return { color: c.muted, interval: 0 };
        // Cut to the band while about ten letters still show; shorter than that, slanted names read better.
        if ((band - 6) / 6.5 >= Math.min(chars, 10)) return { color: c.muted, interval: 0, width: band - 6, overflow: 'truncate' };
        return { color: c.muted, interval: 0, rotate: 35, width: 110, overflow: 'truncate', hideOverlap: true };
      }
      // Fewer ticks on a narrow value axis, so its labels keep even gaps.
      valueAxis.splitNumber = widthOf(chart) < 360 ? 3 : undefined;
      // target="…": a line across the bars at a goal or a limit (not over shares of 100 %).
      if (!percent && series.length) {
        var reached = stacked
          ? rows.map(function (_, ri) { return series.reduce(function (acc, s) { return acc + Math.max(0, s.data[ri] || 0); }, 0); })
          : [].concat.apply([], series.map(function (s) { return s.data; }));
        var mark = chartTarget(ctx, valueAxis, format, horizontal, reached);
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
          var i = ps[0].dataIndex;
          return esc(categories[i]) + ps.map(function (p) {
            var raw = rows[i][ys[p.seriesIndex]];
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
        var widest = longest(series[0].data.map(function (v) { return v === null || v === undefined ? '' : ctx.format(v, format); }));
        option.grid.right = Math.min(140, Math.max(40, widest * 6.5 + 12));
      }
      // Slanted names reach left of the first bar: room for them there.
      if (!horizontal && categoryAxis.axisLabel.rotate) option.grid.left = 64;
      chart.setOption(option);
      // The names fit the room again when the block changes width.
      var labelsFor = width0(chart);
      ctx.onResize(function () {
        var now = width0(chart);
        if (Math.abs(now - labelsFor) < 24) return;
        labelsFor = now;
        var axis = { axisLabel: categoryLabels() };
        var grid = horizontal ? {} : { left: axis.axisLabel.rotate ? 64 : 4 };
        chart.setOption(horizontal ? { yAxis: axis, xAxis: { splitNumber: now < 360 ? 3 : undefined } } : { xAxis: axis, yAxis: { splitNumber: now < 360 ? 3 : undefined }, grid: grid });
      });
      describe(ctx, chart, 'chart.bar', categories, ys.map(function (col, i) { return { name: labels[i] || col, data: series[i].data }; }), percent ? 'ratio' : format);
      if (!percent) saidTarget(ctx, chart, format);
      var clickBar = clickOf(ctx, columnSet(table));
      if (clickBar) {
        chart.on('click', function (p) {
          if (p && rows[p.dataIndex]) clickBar(rows[p.dataIndex]);
        });
      }
      pointsOnHover(ctx, chart, horizontal ? 'y' : 'x', function (i) {
        return rows[i] ? { label: categories[i], column: ys.join(','), row: rows[i] } : null;
      });
      if (limited) {
        var more = document.createElement('div');
        more.className = 'pt-chart-note';
        more.textContent = ctx.t('chart.limited', { n: ctx.format(rows.length, 'int'), total: ctx.format(allCategories, 'int') });
        ctx.el.appendChild(more);
      }
      truncatedNote(ctx, table);
      return function () { chart.dispose(); };
    },
  });

  // ---- pt-line-chart -------------------------------------------------------

  var MAX_LINES = 8;
  /** The measure each chart shows, so drawing it again (to print it light) keeps the person's choice. */
  var chosenMeasure = new WeakMap();

  define('pt-line-chart', {
    render: function (ctx) {
      var table = ctx.data();
      var x = ctx.attr('x');
      var ys = ctx.list('y');
      var split = ctx.attr('series');
      var labels = ctx.list('labels');
      var format = ctx.attr('format');
      // choices="spend:Spend:eur, clicks:Clicks:int": a switch picks which column is drawn.
      var known = columnSet(table);
      var choices = ctx.list('choices').map(function (item) {
        var parts = item.split(':');
        var choice = { column: parts[0].trim(), label: (parts[1] || parts[0]).trim(), format: parts.slice(2).join(':').trim() || format };
        checkColumn(ctx, known, 'choices', choice.column);
        if (choice.format) checkFormat(ctx, known, 'choices', choice.format);
        return choice;
      });
      addTitle(ctx);
      if (!table.rows.length) return empty(ctx);
      var current = null;
      if (choices.length) {
        var wanted = chosenMeasure.get(ctx.el) || ys[0];
        current = choices.filter(function (c) { return c.column === wanted; })[0] || choices[0];
        var bar = document.createElement('div');
        bar.className = 'pt-switch';
        bar.setAttribute('role', 'group');
        choices.forEach(function (choice) {
          var b = document.createElement('button');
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
      var chart = startChart(ctx);
      if (!chart) return;
      function draw() {
        if (current) {
          ys = [current.column];
          format = current.format;
          labels = [current.label];
        }
        drawLines();
      }
      var mixedNote = null;
      var forecastNote = null;
      /** Whether the lines were last named at their ends: drawn again when the room crosses the line. */
      var directDrawn = null;
      ctx.onResize(function () {
        if (directDrawn === null) return;
        var room = widthOf(chart) >= 420;
        if (room !== directDrawn) drawLines();
      });
      function drawLines() {
      var c = ctx.theme.color;
      // A measure in several currencies is not drawn on one scale.
      var fixed = fixFormat(ctx, format, table.rows);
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
      var keyOf = function (r) { return nameOf(r[x]); };
      var categories = [];
      var index = new Map();
      inOrder(ctx, x, table.rows).forEach(function (r) {
        var key = keyOf(r);
        if (!index.has(key)) {
          index.set(key, categories.length);
          categories.push(key);
        }
      });
      var lines = [];
      if (split) {
        var y = ys[0];
        var totals = new Map();
        var values = new Map();
        table.rows.forEach(function (r) {
          var name = r[split] === null || r[split] === undefined || r[split] === '' ? '–' : String(r[split]);
          var line = values.get(name);
          if (!line) {
            line = categories.map(function () { return null; });
            values.set(name, line);
            totals.set(name, 0);
          }
          var v = ctx.toNumber(r[y]);
          var i = index.get(keyOf(r));
          line[i] = (line[i] || 0) + (v || 0);
          totals.set(name, totals.get(name) + (v || 0));
        });
        var names = Array.from(values.keys()).sort(function (a, b) { return totals.get(b) - totals.get(a); });
        var keep = names.length > MAX_LINES ? names.slice(0, MAX_LINES - 1) : names;
        keep.forEach(function (name) { lines.push({ name: name, data: values.get(name) }); });
        if (names.length > keep.length) {
          var other = categories.map(function () { return 0; });
          names.slice(keep.length).forEach(function (name) {
            values.get(name).forEach(function (v, i) { other[i] += v || 0; });
          });
          lines.push({ name: ctx.t('chart.other'), data: other });
        }
      } else {
        // dashed="previous": columns drawn as dashed lines, such as the same days of the period before.
        var dashed = new Set(ctx.list('dashed'));
        ys.forEach(function (col, n) {
          var data = categories.map(function () { return null; });
          table.rows.forEach(function (r) { data[index.get(keyOf(r))] = ctx.toNumber(r[col]); });
          lines.push({ name: labels[n] || col, data: data, dashed: dashed.has(col) });
        });
      }
      // forecast="6": one line carried that many points on by a straight line through it, with a band.
      var ahead = null;
      var aheadFrom = -1;
      var steps = Math.min(60, Math.round(ctx.number('forecast', 0)));
      if (forecastNote) forecastNote.remove();
      forecastNote = null;
      // scenarios="Low:1%, Base:3%, High:6%": the line carried on from its last value, growing by each share a point.
      var scenarios = scenariosOf(ctx);
      var growth = null;
      if (scenarios.length && lines.length === 1 && !lines[0].dashed) {
        var lastAt = -1;
        lines[0].data.forEach(function (v, i) { if (v !== null && v !== undefined) lastAt = i; });
        if (lastAt >= 0) {
          var horizon = steps > 0 ? steps : 6;
          var added = nextCategories(ctx, x, categories, horizon);
          var from0 = lines[0].data[lastAt];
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
          var more = nextCategories(ctx, x, categories, steps);
          categories = categories.concat(more);
          lines[0].data = lines[0].data.concat(more.map(function () { return null; }));
        }
      }
      // Two to four lines are named at their ends, when there is room; then the legend would only repeat them.
      var direct = lines.length >= 2 && lines.length <= 4 && widthOf(chart) >= 420;
      var endRoom = Math.min(120, Math.max(40, longest(lines.map(function (l) { return l.name; })) * 6.5 + 12));
      var solid = lines.filter(function (l) { return !l.dashed; });
      var area = ctx.bool('area', false) && solid.length === 1;
      // One line against what it is compared with: the line in the page's accent, a lone dashed one in grey.
      var against = solid.length === 1 && lines.length > 1;
      var dashedCount = lines.length - solid.length;
      var colorOf = function (line) {
        if (!against) return undefined;
        if (!line.dashed) return ctx.theme.single || ctx.theme.series[0];
        return dashedCount === 1 ? c.muted : undefined;
      };
      var dateLabel = dateLabels(ctx, x, categories);
      var labelAt = function (i) { return dateLabel ? dateLabel(categories[i]) : categories[i]; };
      var option = baseOption(ctx);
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
        var points = line.data.filter(function (v) { return v !== null && v !== undefined; }).length;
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
      var described = lines;
      if (growth) {
        // Each scenario dashed, in a colour of its own, named at its end.
        var palette = seriesColors(ctx, growth.lines.length + 1, true);
        var room = Math.min(120, Math.max(40, longest(growth.lines.map(function (g) { return g.name; })) * 6.5 + 12));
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
        var goal = ctx.number('target', NaN);
        var words = growth.lines.map(function (g) {
          if (!Number.isFinite(goal)) return g.name + ' ' + (g.rate > 0 ? '+' : '') + ctx.format(g.rate, 'ratio');
          var start = g.data[growth.from];
          var up = goal >= start;
          var at = -1;
          for (var i = growth.from; i < g.data.length; i++) {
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
      if (ahead) {
        // From the last point: the forecast dashed, and its band as a shade stacked on its low end.
        var start = lines[0].data[aheadFrom];
        if (start === null || start === undefined) start = ahead.atLast;
        var from = function (first, values) {
          var out = categories.map(function () { return null; });
          [first].concat(values).forEach(function (v, j) { out[aheadFrom + j] = v; });
          return out;
        };
        var forecast = from(start, ahead.values);
        var low = from(start, ahead.low);
        var high = from(start, ahead.high);
        var accent = ctx.theme.single || ctx.theme.series[0];
        var forecastName = ctx.t('forecast.name');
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
          var i = ps[0].dataIndex;
          var out = esc(labelAt(i));
          var v = lines[0].data[i];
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
      var mark = chartTarget(ctx, option.yAxis, format, false, [].concat.apply(ahead ? high.slice() : [], described.map(function (l) { return l.data; })));
      if (mark && option.series.length) option.series[0].markLine = mark;
      chart.setOption(option, true);
      // Only two to four lines can be named at their ends; for the others the room changes nothing.
      directDrawn = lines.length >= 2 && lines.length <= 4 ? direct : null;
      describe(ctx, chart, 'chart.line', categories.map(function (_, i) { return labelAt(i); }), described, format);
      saidTarget(ctx, chart, format);
      var byCategory = new Map();
      if (!split) table.rows.forEach(function (r) { if (!byCategory.has(keyOf(r))) byCategory.set(keyOf(r), r); });
      pointsOnHover(ctx, chart, 'x', function (i) {
        var key = categories[i];
        if (key === undefined) return null;
        return { label: labelAt(i), column: ys.join(','), row: byCategory.get(key) };
      });
      }
      draw();
      truncatedNote(ctx, table);
      return function () { chart.dispose(); };
    },
  });

  /**
   * A table that may be wider than its block, in a box that scrolls sideways.
   * Its first column stays in place (the style sheet), a shade at an edge says
   * more columns lie that way, and while it overflows the box is a named region
   * the keyboard can focus and scroll. update() is called after each drawing.
   */
  function scrollable(ctx, table, titleEl) {
    var frame = document.createElement('div');
    frame.className = 'pt-scroll-frame';
    var box = document.createElement('div');
    box.className = 'pt-scroll';
    box.appendChild(table);
    frame.appendChild(box);
    var update = function () {
      var over = box.scrollWidth > box.clientWidth + 1;
      frame.classList.toggle('pt-can-left', over && box.scrollLeft > 1);
      frame.classList.toggle('pt-can-right', over && box.scrollLeft + box.clientWidth < box.scrollWidth - 1);
      if (over) {
        box.tabIndex = 0;
        box.setAttribute('role', 'region');
        box.setAttribute('aria-label', ctx.t('table.scrolls', { title: titleEl ? titleEl.textContent : ctx.t('table.name') }));
      } else {
        box.removeAttribute('tabindex');
        box.removeAttribute('role');
        box.removeAttribute('aria-label');
      }
    };
    box.addEventListener('scroll', update, { passive: true });
    ctx.onResize(update);
    return { frame: frame, update: update };
  }

  /**
   * max-height="560": a long table keeps within that height and scrolls inside, its header (and totals)
   * in view. Only with a mouse on a screen at least 768 px wide (the style sheet): on touch a scroller
   * inside the page traps the finger, so there the whole table shows.
   */
  function capHeight(ctx, frame) {
    var max = ctx.number('max-height', 0);
    if (max <= 0) return;
    frame.classList.add('pt-scroll-capped');
    frame.style.setProperty('--pt-max-h', Math.max(160, Math.min(1200, max)) + 'px');
  }

  /** Tells screen readers what a table's search or sort just did, in a region of its own. */
  function announcer(wrap) {
    var region = document.createElement('div');
    region.className = 'pt-sr-only';
    region.setAttribute('role', 'status');
    wrap.appendChild(region);
    return function (text) { region.textContent = text; };
  }

  // ---- pt-table ------------------------------------------------------------

  /** Rows added by each "Show more". */
  var TABLE_PAGE = 200;
  /** Rows a table shows at most; the CSV download has the rest. */
  var TABLE_CAP = 1000;
  /** Milliseconds the search waits for typing to pause. */
  var SEARCH_DELAY = 150;

  define('pt-table', {
    render: function (ctx) {
      var table = ctx.data();
      var columns = ctx.list('columns');
      if (!columns.length) columns = table.columns.map(function (col) { return col.name; });
      var headers = ctx.list('headers');
      var known = columnSet(table);
      /** "col:rest" pairs of a text attribute, each checked: the column must be in the data. */
      function columnPairs(attribute, example) {
        return ctx.list(attribute).map(function (pair) {
          var i = pair.indexOf(':');
          if (i <= 0) fail(ctx, 'attr.pair', { attribute: attribute, item: pair, example: example });
          return [pair.slice(0, i).trim(), pair.slice(i + 1).trim()];
        });
      }
      // Keyed by column names, which come from the data: no inherited keys.
      var formats = Object.create(null);
      columnPairs('formats', 'revenue:money').forEach(function (p) {
        checkFormat(ctx, known, 'formats', p[1]);
        formats[p[0]] = p[1];
      });
      var numeric = Object.create(null);
      columns.forEach(function (col) {
        var f = formats[col];
        numeric[col] = ctx.kind(col) === 'number' || Boolean(f && f !== 'text' && f !== 'date' && f !== 'datetime' && f !== 'month');
      });
      var maxRows = ctx.number('max-rows', 50);
      // Rows are added a page at a time, up to a cap; past it the CSV has them all.
      var cap = Math.max(TABLE_CAP, maxRows);
      var state = { sort: null, dir: 1, query: '', limit: maxRows };
      var details = Object.create(null);
      columnPairs('details', 'campaign:campaign_id').forEach(function (p) {
        checkColumn(ctx, known, 'details', p[0]);
        checkColumn(ctx, known, 'details', p[1]);
        details[p[0]] = p[1];
      });
      var chips = Object.create(null);
      ctx.list('chips').forEach(function (col) { chips[col] = true; });
      // bars: a bar in each cell, as long as its value against the largest shown.
      var bars = Object.create(null);
      ctx.list('bars').forEach(function (col) { bars[col] = true; });
      // split="won,lost,open": those columns as one bar of 100 % in a column of its own, after the others,
      // each part its share of the row's sum of them; a legend over the table names the parts.
      var split = ctx.list('split');
      split.forEach(function (col) { checkColumn(ctx, known, 'split', col); });
      if (split.length === 1) fail(ctx, 'table.splitOne');
      var splitLabels = ctx.list('split-labels');
      var splitHeader = ctx.attr('split-header') || ctx.t('table.split');
      var splitScale = ctx.attr('split-scale') || 'categories';
      // Without columns, the parts are not shown twice: as numbers and in the bar.
      if (!ctx.list('columns').length && split.length) columns = columns.filter(function (col) { return split.indexOf(col) < 0; });
      var splitColors = split.length ? splitPalette(ctx, split.length, splitScale) : [];
      // split-colors="s6,s1,neutral": a colour of the page for each part, when the parts mean something
      // (a sale green, a lead nobody reached grey); it takes the place of split-scale.
      var namedColors = split.length ? ctx.list('split-colors') : [];
      if (namedColors.length) {
        if (namedColors.length !== split.length) fail(ctx, 'table.splitColors', { parts: split.length, colors: namedColors.length });
        splitColors = namedColors.map(function (name) {
          if (SPLIT_COLORS.indexOf(name) < 0) fail(ctx, 'table.splitColor', { item: name });
          return 'var(--' + name + ')';
        });
      }
      // split-after="leads": the split's column comes after that one; by default, after the last.
      var splitAfter = split.length ? ctx.attr('split-after') || '' : '';
      if (splitAfter && columns.indexOf(splitAfter) < 0) fail(ctx, 'table.splitAfter', { column: splitAfter });
      var splitAt = !split.length ? -1 : splitAfter ? columns.indexOf(splitAfter) : columns.length - 1;
      /** A row's parts, a missing or negative one as nothing. */
      function splitValues(r) {
        return split.map(function (col) {
          var v = ctx.toNumber(r[col]);
          return v !== null && v > 0 ? v : 0;
        });
      }
      function sumOf(values) {
        return values.reduce(function (acc, v) { return acc + v; }, 0);
      }
      // lights="margin:up:0.3:0.15": a status by thresholds, with a word and a shape, not only a colour.
      var lights = Object.create(null);
      ctx.list('lights').forEach(function (item) {
        var parts = item.split(':').map(function (s) { return s.trim(); });
        var good = Number(parts[2]);
        var warn = Number(parts[3]);
        if (parts.length !== 4 || (parts[1] !== 'up' && parts[1] !== 'down') || parts[2] === '' || parts[3] === '' || !Number.isFinite(good) || !Number.isFinite(warn)) {
          fail(ctx, 'attr.lights', { item: item });
        }
        checkColumn(ctx, known, 'lights', parts[0]);
        lights[parts[0]] = { up: parts[1] === 'up', good: good, warn: warn };
      });
      function lightOf(rule, value) {
        var v = ctx.toNumber(value);
        if (v === null) return null;
        if (rule.up) return v >= rule.good ? 'good' : v >= rule.warn ? 'warn' : 'bad';
        return v <= rule.good ? 'good' : v <= rule.warn ? 'warn' : 'bad';
      }
      var highlight = ctx.attr('highlight');
      // Detail lists: drill-cells says which columns open it and with which value.
      var drill = ctx.attr('drill');
      var drillRow = pairs(ctx.list('drill-row'));
      drillRow.forEach(function (p) { checkColumn(ctx, known, 'drill-row', p[1]); });
      var drillCells = Object.create(null);
      pairs(ctx.list('drill-cells')).forEach(function (p) {
        checkColumn(ctx, known, 'drill-cells', p[0]);
        drillCells[p[0]] = p[1];
      });
      var drillParam = ctx.attr('drill-param') || 'figure';
      // edit: a table of the team's files the page lets people change; the cells of its columns change in place,
      // for whoever may change it (ctx.editable says nothing to a viewer, a shared link, or paper).
      var editName = ctx.attr('edit');
      var editDef = editName && ctx.editable ? ctx.editable(editName) : undefined;
      var editCols = Object.create(null);
      if (editDef) editDef.columns.forEach(function (c) { if (known.has(c)) editCols[c] = true; });
      // click-filters / click-tab: the cells of click-column (the first shown by default) set the page's filters.
      var clickRow = clickOf(ctx, known);
      var clickCol = clickRow ? ctx.attr('click-column') || columns[0] : null;
      if (clickCol) checkColumn(ctx, known, 'click-column', clickCol);
      function keyOf(r) {
        var key = {};
        editDef.key.forEach(function (k) { key[k] = r[k]; });
        return key;
      }
      // where: rows to show; total-row: rows shown at the bottom as totals, never sorted or searched.
      var where = ctx.attr('where');
      var totalRow = ctx.attr('total-row');
      var visible = where ? table.rows.filter(function (r) { return ctx.test(where, r); }) : table.rows;
      var totals = totalRow ? visible.filter(function (r) { return ctx.test(totalRow, r); }) : [];
      var bodyRows = totalRow ? visible.filter(function (r) { return !ctx.test(totalRow, r); }) : visible;
      // The split's parts are shares when every row's add up to one or to a hundred; otherwise they are
      // counts, and each part says its count as well as its share.
      var splitCounts = split.length > 0 && !visible.every(function (r) {
        var sum = sumOf(splitValues(r));
        return !(sum > 0) || Math.abs(sum - 1) <= 0.02 || Math.abs(sum - 100) <= 2;
      });
      // totals: columns added up in a total row over the rows shown (after search); ratios: derived from those sums.
      var sumCols = ctx.list('totals');
      // A ratio divides sums from totals (or ratios before it): anything else would stay blank.
      var summed = new Set(sumCols);
      var ratioDefs = ctx.list('ratios').map(function (item) {
        var m = /^([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\/\s*([A-Za-z_]\w*)(?:\s*\*\s*([0-9]+(?:\.[0-9]+)?))?$/.exec(item);
        if (!m || !summed.has(m[2]) || !summed.has(m[3])) fail(ctx, 'attr.ratio', { item: item });
        summed.add(m[1]);
        return { name: m[1], num: m[2], den: m[3], factor: m[4] ? Number(m[4]) : 1 };
      });
      // A format for a column the data does not have formats nothing, and is left alone: pages often give
      // several tables one list of formats. A shown column the data lacks is refused when the page is saved.
      /** The first cell of a total row: totals-label, or Total (n rows). */
      function totalLabel(n) {
        return (ctx.attr('totals-label') || ctx.t('table.total')).replace('{n}', ctx.format(n, 'int'));
      }
      function totalOf(rows) {
        var t = Object.create(null);
        sumCols.forEach(function (c) {
          t[c] = rows.reduce(function (acc, r) { return acc + (ctx.toNumber(r[c]) || 0); }, 0);
        });
        // A column of money in several currencies has no total; one in a single currency keeps it.
        var mixed = Object.create(null);
        sumCols.forEach(function (c) {
          var spec = formats[c] && formats[c].split(':');
          var codes = currenciesOf(ctx, formats[c], rows);
          if (codes.length > 1) {
            mixed[c] = true;
            t[c] = ctx.t('money.mixed');
          } else if (spec && spec.length === 2 && !/^[A-Z]{3}$/.test(spec[1]) && codes[0]) {
            t[spec[1]] = codes[0];
          }
        });
        ratioDefs.forEach(function (d) {
          var den = ctx.toNumber(t[d.den]);
          t[d.name] = mixed[d.num] || mixed[d.den] ? null : den ? (ctx.toNumber(t[d.num]) || 0) / den * d.factor : null;
        });
        t[columns[0]] = totalLabel(rows.length);
        return t;
      }
      // compare="spend:spend_prev:none, cpc:cpc_prev:down": change against the previous period.
      var compares = Object.create(null);
      ctx.list('compare').forEach(function (item) {
        var parts = item.split(':').map(function (s) { return s.trim(); });
        var better = parts[2] || 'none';
        if (parts.length < 2 || parts.length > 3 || ['up', 'down', 'none'].indexOf(better) < 0) fail(ctx, 'attr.compare', { item: item });
        checkColumn(ctx, known, 'compare', parts[0]);
        checkColumn(ctx, known, 'compare', parts[1]);
        compares[parts[0]] = { previous: parts[1], better: better };
      });

      var titleEl = addTitle(ctx);
      var wrap = document.createElement('div');
      wrap.className = ctx.bool('dense', false) ? 'pt-table pt-dense' : 'pt-table';
      ctx.el.appendChild(wrap);

      // The download is what the table shows: every row its search keeps, in its order, with its columns and headers.
      function downloadShown() {
        ctx.download(ctx.attr('data'), {
          columns: columns,
          headers: columns.map(function (col, i) { return headers[i] || col; }),
          rows: state.view || bodyRows,
        });
      }

      var searchTimer = 0;
      var withSearch = ctx.bool('search', false);
      var withDownload = ctx.bool('download', false);
      if (withSearch || withDownload) {
        var tools = document.createElement('div');
        tools.className = 'pt-table-tools';
        if (withSearch) {
          var input = document.createElement('input');
          input.type = 'search';
          input.placeholder = ctx.t('table.search');
          input.setAttribute('aria-label', ctx.t('table.searchLabel'));
          // Typing redraws once it pauses, not on every key.
          input.addEventListener('input', function () {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(function () {
              var query = input.value.trim().toLowerCase();
              if (query === state.query) return;
              state.query = query;
              state.limit = maxRows;
              var found = draw();
              say(query ? (found ? ctx.t('table.matches', { n: ctx.format(found, 'int') }) : ctx.t('table.noMatch')) : '');
            }, SEARCH_DELAY);
          });
          tools.appendChild(input);
        }
        if (withDownload) {
          var dl = document.createElement('button');
          dl.type = 'button';
          dl.className = 'pt-link';
          dl.textContent = ctx.t('table.download');
          dl.addEventListener('click', downloadShown);
          tools.appendChild(dl);
        }
        wrap.appendChild(tools);
      }
      // The names of the split's parts, once over the table rather than in every row.
      if (split.length) {
        var splitLegend = make('ul', 'pt-split-legend');
        splitLegend.setAttribute('aria-label', splitHeader);
        split.forEach(function (col, i) {
          var key = make('span', 'pt-split-key');
          key.setAttribute('aria-hidden', 'true');
          key.setAttribute('style', 'background: ' + splitColors[i]);
          var li = make('li');
          join(li, [key, make('span', null, splitLabels[i] || col)]);
          splitLegend.appendChild(li);
        });
        wrap.appendChild(splitLegend);
      }
      var el = document.createElement('table');
      if (titleEl) el.setAttribute('aria-labelledby', titleEl.id);
      var thead = document.createElement('thead');
      var tbody = document.createElement('tbody');
      var tfoot = document.createElement('tfoot');
      el.appendChild(thead);
      el.appendChild(tbody);
      el.appendChild(tfoot);
      var scroll = scrollable(ctx, el, titleEl);
      capHeight(ctx, scroll.frame);
      wrap.appendChild(scroll.frame);
      var say = announcer(wrap);
      // Under the table: how many rows are shown, and either more of them or the CSV.
      var paging = document.createElement('div');
      paging.className = 'pt-table-paging';
      var pagingText = document.createElement('span');
      var more = document.createElement('button');
      more.type = 'button';
      more.className = 'pt-table-more';
      var csv = document.createElement('button');
      csv.type = 'button';
      csv.className = 'pt-link';
      csv.textContent = ctx.t('table.download');
      csv.addEventListener('click', downloadShown);
      paging.appendChild(pagingText);
      paging.appendChild(more);
      paging.appendChild(csv);
      more.addEventListener('click', function () {
        state.limit = Math.min(state.limit + TABLE_PAGE, cap);
        draw();
        // At the cap the button goes away: the CSV takes the focus.
        if (more.hidden && csv.isConnected) csv.focus();
      });
      function showPaging(total, shown) {
        if (total <= shown) {
          paging.remove();
          return;
        }
        var int = function (n) { return ctx.format(n, 'int'); };
        var capped = shown >= cap;
        pagingText.textContent = ctx.t(capped ? 'table.capped' : 'table.shown', { shown: int(shown), total: int(total) });
        more.hidden = capped;
        more.textContent = ctx.t('table.showMore', { n: int(Math.min(TABLE_PAGE, total - shown, cap - shown)) });
        csv.hidden = !capped;
        if (!paging.isConnected) wrap.appendChild(paging);
      }

      // The header is built once: sorting updates it in place, so the button
      // the person pressed keeps the keyboard focus.
      var headerCells = [];
      var headerRow = document.createElement('tr');
      columns.forEach(function (col, i) {
        var th = document.createElement('th');
        if (numeric[col]) th.className = 'num';
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = headers[i] || col;
        var mark = document.createElement('span');
        mark.className = 'pt-sort';
        mark.setAttribute('aria-hidden', 'true');
        b.appendChild(mark);
        b.addEventListener('click', function () {
          if (state.sort === col) state.dir = -state.dir;
          else {
            state.sort = col;
            state.dir = numeric[col] ? -1 : 1;
          }
          header();
          draw();
          say(ctx.t(state.dir > 0 ? 'table.sortedUp' : 'table.sortedDown', { column: headers[i] || col }));
        });
        th.appendChild(b);
        headerRow.appendChild(th);
        headerCells.push({ th: th, mark: mark, col: col });
        // The split is not sorted: its parts have no one order.
        if (i === splitAt) headerRow.appendChild(make('th', 'pt-split-head', splitHeader));
      });
      thead.appendChild(headerRow);

      function header() {
        headerCells.forEach(function (cell) {
          var on = state.sort === cell.col;
          cell.th.setAttribute('aria-sort', on ? (state.dir > 0 ? 'ascending' : 'descending') : 'none');
          cell.mark.textContent = on ? (state.dir > 0 ? '▲' : '▼') : '';
        });
      }

      function draw() {
        var rows = bodyRows;
        if (state.query) {
          rows = rows.filter(function (r) {
            return columns.concat(Object.keys(details).map(function (k) { return details[k]; })).some(function (col) {
              return String(r[col] === null || r[col] === undefined ? '' : r[col]).toLowerCase().indexOf(state.query) >= 0;
            });
          });
        }
        if (state.sort) {
          var col = state.sort;
          // Empty cells go last whichever way the column is sorted: a missing value is not a zero,
          // and should not sit among the top or the bottom of a ranking.
          rows = rows.slice().sort(function (a, b) {
            var x = numeric[col] ? ctx.toNumber(a[col]) : a[col];
            var y = numeric[col] ? ctx.toNumber(b[col]) : b[col];
            var noX = x === null || x === undefined || x === '';
            var noY = y === null || y === undefined || y === '';
            if (noX || noY) return noX === noY ? 0 : noX ? 1 : -1;
            if (numeric[col]) return (/** @type {number} */ (x) - /** @type {number} */ (y)) * state.dir;
            return String(x).localeCompare(String(y), ctx.locale) * state.dir;
          });
        }
        // What a download gives: all the rows found, not only those drawn so far.
        state.view = rows;
        var shown = rows.slice(0, state.limit);
        // The longest bar of each column is its largest value shown.
        var barMax = Object.create(null);
        Object.keys(bars).forEach(function (col) {
          barMax[col] = shown.reduce(function (acc, r) { return Math.max(acc, Math.abs(ctx.toNumber(r[col]) || 0)); }, 0);
        });
        tbody.textContent = '';
        tfoot.textContent = '';
        shown.forEach(function (r) { tbody.appendChild(rowOf(r)); });
        totals.forEach(function (r) {
          var tr = rowOf(r, false, rows.length);
          tr.classList.add('pt-total');
          tfoot.appendChild(tr);
        });
        if (sumCols.length && rows.length) {
          var sum = rowOf(totalOf(rows), true);
          sum.classList.add('pt-total');
          tfoot.appendChild(sum);
        }
        /** A row; a total row of the data (total-row) also says how many rows it adds up (counted). */
        function rowOf(r, computed, counted) {
          var tr = document.createElement('tr');
          var marked = highlight && ctx.test(highlight, r);
          if (marked) tr.className = 'pt-highlight';
          columns.forEach(function (col, ci) {
            var td = document.createElement('td');
            if (numeric[col]) td.className = 'num';
            if (ctx.mark) ctx.mark(td, { column: col, label: headers[ci] || col, row: r });
            if (computed && !(col in r)) {
              tr.appendChild(td);
              if (ci === splitAt) tr.appendChild(splitCell(r));
              return;
            }
            // A total row of the data whose first cell is empty is named as a computed one is.
            var unnamed = ci === 0 && counted !== undefined && (r[col] === null || r[col] === undefined || r[col] === '');
            // The label of a total row stays on one line ("Total (5 rows)").
            if (ci === 0 && (computed || unnamed)) td.className = (td.className ? td.className + ' ' : '') + 'pt-total-label';
            var text = ci === 0 && computed ? String(r[col]) : unnamed ? totalLabel(counted) : ctx.format(r[col], formats[col], r);
            if (chips[col] && r[col] !== null && r[col] !== undefined && r[col] !== '') {
              var chip = document.createElement('span');
              chip.className = 'chip';
              chip.textContent = text;
              td.appendChild(chip);
            } else if (clickCol === col && !computed && !editCols[col] && r[col] !== null && r[col] !== undefined && r[col] !== '') {
              var go = document.createElement('span');
              go.textContent = text;
              linkable(ctx, go, function () { clickRow(r); });
              td.appendChild(go);
            } else if (drill && !computed && col in drillCells && !editCols[col] && ctx.toNumber(r[col])) {
              var link = document.createElement('span');
              link.textContent = text;
              var inputs = Object.create(null);
              drillRow.forEach(function (p) { inputs[p[0]] = r[p[1]]; });
              inputs[drillParam] = drillCells[col];
              var rowLabel = columns.filter(function (c) { return !numeric[c]; }).map(function (c) { return r[c]; }).filter(Boolean).join(' · ');
              drillable(ctx, link, function () { ctx.drill(drill, inputs, (headers[ci] || col) + (rowLabel ? ' · ' + rowLabel : '')); });
              td.appendChild(link);
            } else {
              td.textContent = text;
            }
            if (editDef && !computed && editCols[col]) editableCell(ctx, td, editName, col, headers[ci] || col, r, keyOf(r), ctx.kind(col));
            var cmp = compares[col];
            if (cmp) {
              var d = delta(ctx, r[col], r[cmp.previous], cmp.better, formats[col], r, undefined, ctx.attr('change'));
              if (d) {
                td.appendChild(document.createElement('br'));
                td.appendChild(d);
              }
            }
            var sub = details[col];
            if (sub && r[sub] !== null && r[sub] !== undefined && r[sub] !== '') {
              var small = document.createElement('span');
              small.className = 'pt-cell-sub';
              small.textContent = String(r[sub]);
              td.appendChild(small);
            }
            var rule = lights[col];
            var status = rule && !computed ? lightOf(rule, r[col]) : null;
            if (status) {
              var light = document.createElement('span');
              light.className = 'pt-light ' + status;
              light.setAttribute('role', 'img');
              light.setAttribute('aria-label', ctx.t('light.' + status));
              light.title = ctx.t('light.' + status);
              // On a touch screen (no hover title), the word beside the sign.
              light.setAttribute('data-word', ctx.t('light.' + status));
              light.textContent = status === 'good' ? '●' : status === 'warn' ? '▲' : '■';
              td.insertBefore(light, td.firstChild);
            }
            var n = bars[col] && !computed ? ctx.toNumber(r[col]) : null;
            if (n !== null && barMax[col]) {
              // The value and its bar side by side; the bar says nothing to a screen reader the number does not.
              var cell = document.createElement('div');
              cell.className = 'pt-bar-cell';
              var track = document.createElement('span');
              track.className = 'pt-cell-bar' + (n < 0 ? ' neg' : '');
              track.setAttribute('aria-hidden', 'true');
              var fill = document.createElement('span');
              fill.style.width = Math.round((Math.abs(n) / barMax[col]) * 100) + '%';
              track.appendChild(fill);
              var value = document.createElement('span');
              value.className = 'pt-bar-value';
              while (td.firstChild) value.appendChild(td.firstChild);
              cell.appendChild(track);
              cell.appendChild(value);
              td.appendChild(cell);
            }
            tr.appendChild(td);
            if (ci === splitAt) tr.appendChild(splitCell(r));
          });
          // A highlighted row has a mark at its start (the style sheet's) and says so to screen readers.
          if (marked && tr.firstChild) {
            var flag = document.createElement('span');
            flag.className = 'pt-sr-only';
            flag.textContent = ctx.t('table.highlighted') + ': ';
            tr.firstChild.insertBefore(flag, tr.firstChild.firstChild);
          }
          return tr;
        }
        /** The row's parts as one bar of 100 %; a row whose parts add up to nothing has an empty cell. */
        function splitCell(r) {
          var td = make('td', 'pt-split-cell');
          var values = splitValues(r);
          var sum = sumOf(values);
          if (!(sum > 0)) return td;
          if (ctx.mark) ctx.mark(td, { column: split[0], label: splitHeader, row: r });
          var bar = make('span', 'pt-split');
          bar.setAttribute('aria-hidden', 'true');
          var said = [];
          split.forEach(function (col, i) {
            if (!values[i]) return;
            var text = (splitLabels[i] || col) + ': ' + (splitCounts ? ctx.format(values[i], formats[col] || 'num', r) + ' · ' : '') + ctx.format(values[i] / sum, 'ratio');
            var part = make('span');
            part.setAttribute('style', 'flex: ' + (values[i] / sum).toFixed(5) + ' 1 0%; background: ' + splitColors[i]);
            part.title = text;
            bar.appendChild(part);
            said.push(text);
          });
          td.appendChild(bar);
          td.appendChild(spoken(said.join(', ')));
          return td;
        }
        if (!shown.length) {
          var tr = document.createElement('tr');
          var td = document.createElement('td');
          td.colSpan = columns.length + (split.length ? 1 : 0);
          td.className = 'pt-empty';
          td.textContent = state.query ? ctx.t('table.noMatch') : ctx.t('data.empty');
          tr.appendChild(td);
          tbody.appendChild(tr);
        }
        showPaging(rows.length, shown.length);
        scroll.update();
        return rows.length;
      }

      header();
      draw();
      truncatedNote(ctx, table);
      return function () { clearTimeout(searchTimer); };
    },
  });

  // ---- pt-tree -------------------------------------------------------------

  define('pt-tree', {
    render: function (ctx) {
      var table = ctx.data();
      var levels = ctx.list('levels');
      var valueCol = ctx.attr('value');
      var format = ctx.attr('format') || 'num';
      var rootLabel = ctx.attr('root');
      var headers = ctx.list('headers');
      var openLevels = ctx.number('open-levels', 99);
      var drill = ctx.attr('drill');
      /** The values of each level from the top down to a node: the inputs of its detail list. */
      function pathOf(node) {
        var inputs = Object.create(null);
        // Each node knows its level's column: a row that skips a level (empty value) does not shift the others.
        for (var n = node; n && n.depth > 0; n = n.parent) inputs[n.level] = n.label;
        return inputs;
      }

      // Build the tree in the order rows arrive. Children are found by their label in a Map:
      // a value such as "constructor" or "__proto__" is a label like any other.
      var root = { label: rootLabel || '', value: 0, children: [], index: new Map(), depth: 0, key: 'root', rows: [] };
      table.rows.forEach(function (r) {
        var v = ctx.toNumber(r[valueCol]) || 0;
        var node = root;
        node.value += v;
        node.rows.push(r);
        levels.forEach(function (col) {
          var label = r[col];
          if (label === null || label === undefined || label === '') return;
          label = String(label);
          // A value of one level is not the same node as the same value of another (after a skipped level).
          var id = col + '\u0001' + label;
          var child = node.index.get(id);
          if (!child) {
            child = { label: label, level: col, value: 0, children: [], index: new Map(), depth: node.depth + 1, key: node.key + '\u0002' + id, parent: node, rows: [] };
            node.index.set(id, child);
            node.children.push(child);
          }
          child.value += v;
          child.rows.push(r);
          node = child;
        });
      });

      // Bars take the color of their branch: the first level that splits into several groups.
      var palette = ctx.theme.series;
      var branchDepth = root.children.length > 1 ? 1 : 2;
      var branches = new Map();
      var nextColor = 0;
      function colorOf(node) {
        if (node.depth < branchDepth) return ctx.theme.color.accent;
        var b = node;
        while (b.depth > branchDepth) b = b.parent;
        if (!branches.has(b.key)) branches.set(b.key, palette[nextColor++ % palette.length]);
        return branches.get(b.key);
      }

      var collapsed = new Set();
      function setDefault(node) {
        if (node.depth >= openLevels && node.children.length) collapsed.add(node.key);
        node.children.forEach(setDefault);
      }
      setDefault(root);

      var titleEl = addTitle(ctx);
      if (!table.rows.length) return empty(ctx);

      var wrap = document.createElement('div');
      wrap.className = 'pt-tree';
      var tools = document.createElement('div');
      tools.className = 'pt-tree-tools';
      var openAll = document.createElement('button');
      openAll.type = 'button';
      openAll.textContent = ctx.t('tree.expandAll');
      var closeAll = document.createElement('button');
      closeAll.type = 'button';
      closeAll.textContent = ctx.t('tree.collapseAll');
      tools.appendChild(openAll);
      tools.appendChild(closeAll);
      // Expand and collapse all mean something only when a branch folds.
      if (root.children.some(function (c) { return c.children.length; })) wrap.appendChild(tools);
      var el = document.createElement('table');
      if (titleEl) el.setAttribute('aria-labelledby', titleEl.id);
      var thead = document.createElement('thead');
      var hr = document.createElement('tr');
      [headers[0] || ctx.t('tree.level'), headers[1] || ctx.t('tree.value'), headers[2] || ctx.t('tree.pctTotal'), headers[3] || ctx.t('tree.pctParent'), ''].forEach(function (text, i) {
        var th = document.createElement('th');
        th.textContent = text;
        if (i > 0 && i < 4) th.className = 'num';
        hr.appendChild(th);
      });
      thead.appendChild(hr);
      el.appendChild(thead);
      var tbody = document.createElement('tbody');
      el.appendChild(tbody);
      // A tree is as wide as its columns need: narrower than that it scrolls sideways, like a table.
      var scroll = scrollable(ctx, el, titleEl);
      wrap.appendChild(scroll.frame);
      ctx.el.appendChild(wrap);

      var total = root.value;
      var max = Math.max(total, 1);
      var mixedCache = new Map();
      function isMixed(node) {
        if (!mixedCache.has(node.key)) mixedCache.set(node.key, currenciesOf(ctx, format, node.rows).length > 1);
        return mixedCache.get(node.key);
      }
      // The rows are drawn again on every fold: the branch's button is found again
      // by its node, so the keyboard focus stays where the person left it.
      var toggles = new Map();
      function toggle(key) {
        if (collapsed.has(key)) collapsed.delete(key);
        else collapsed.add(key);
        draw();
        var again = toggles.get(key);
        if (again) again.focus();
      }
      function draw() {
        tbody.textContent = '';
        toggles.clear();
        function addRow(node, depth) {
          var tr = document.createElement('tr');
          tr.className = 'pt-depth-' + depth + (node.children.length ? ' pt-parent' : '');
          var td = document.createElement('td');
          var label = document.createElement('div');
          label.className = 'pt-tree-label';
          label.style.paddingLeft = (depth * 16) + 'px';
          if (node.children.length) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'pt-tree-toggle';
            var isOpen = !collapsed.has(node.key);
            // A chevron drawn by the style sheet, turned when the branch is open.
            b.classList.toggle('open', isOpen);
            b.setAttribute('aria-expanded', String(isOpen));
            b.setAttribute('aria-label', ctx.t(isOpen ? 'tree.collapse' : 'tree.expand', { label: node.label }));
            b.addEventListener('click', function () { toggle(node.key); });
            toggles.set(node.key, b);
            label.appendChild(b);
          } else {
            var sp = document.createElement('span');
            sp.className = 'pt-tree-spacer';
            label.appendChild(sp);
          }
          // A plain table has no row levels: the level is read out before the label instead.
          if (depth > 0) {
            var level = document.createElement('span');
            level.className = 'pt-sr-only';
            level.textContent = ctx.t('tree.rowLevel', { n: depth + 1 }) + ', ';
            label.appendChild(level);
          }
          var text = document.createElement('span');
          text.textContent = node.label;
          label.appendChild(text);
          td.appendChild(label);
          tr.appendChild(td);
          // Shares of a total that mixes currencies mean nothing: they show as –.
          var parentValue = node.parent && !isMixed(node.parent) ? node.parent.value : null;
          var shareOfAll = total && !isMixed(root) && !isMixed(node);
          [ctx.format(node.value, format, node.rows),
           shareOfAll ? ctx.format(node.value / total, 'ratio') : '–',
           node.parent && node.parent !== root || (node.parent === root && rootLabel) ? (parentValue && !isMixed(node) ? ctx.format(node.value / parentValue, 'ratio') : '–') : ''
          ].forEach(function (value, i) {
            var c = document.createElement('td');
            c.className = 'num';
            if (i === 0 && drill && node.value) {
              var link = document.createElement('span');
              link.textContent = value;
              drillable(ctx, link, function () { ctx.drill(drill, pathOf(node), node.label); });
              c.appendChild(link);
            } else {
              c.textContent = value;
            }
            tr.appendChild(c);
          });
          var barCell = document.createElement('td');
          barCell.className = 'pt-tree-bar';
          var track = document.createElement('div');
          track.className = 'pt-tree-track';
          var fill = document.createElement('div');
          fill.className = 'pt-tree-fill';
          fill.style.width = Math.max(0, (node.value / max) * 100) + '%';
          fill.style.background = colorOf(node);
          // Below its branch a bar is lighter. By the node's level, as its color is: the rows' indent
          // starts one level later when there is no root row.
          if (node.depth > branchDepth) fill.style.opacity = '0.65';
          track.appendChild(fill);
          // Bars of amounts in different currencies cannot share a scale.
          if (!isMixed(root)) barCell.appendChild(track);
          tr.appendChild(barCell);
          tbody.appendChild(tr);
          if (!collapsed.has(node.key)) node.children.forEach(function (child) { addRow(child, depth + 1); });
        }
        if (rootLabel) addRow(root, 0);
        else root.children.forEach(function (child) { addRow(child, 0); });
        scroll.update();
      }
      openAll.addEventListener('click', function () {
        collapsed.clear();
        draw();
      });
      closeAll.addEventListener('click', function () {
        function close(node) {
          if (node.children.length && node !== root) collapsed.add(node.key);
          node.children.forEach(close);
        }
        collapsed.clear();
        close(root);
        draw();
      });
      draw();
      // Every level adds up rows: over a cut-off data source the totals are partial.
      truncatedNote(ctx, table, true);
    },
  });

  // ---- shared by the components below -------------------------------------

  /** Category labels of an x column: dates in the page's words, a dash for an empty value. */
  function categoryLabels(ctx, x, rows) {
    var dateLabel = dateLabels(ctx, x, rows.map(function (r) { return r[x]; }));
    return rows.map(function (r) {
      var v = r[x];
      if (v === null || v === undefined || v === '') return '–';
      return dateLabel ? dateLabel(v) : String(v);
    });
  }

  /**
   * Colours of a chart's series, in order. When the first series stands alone
   * (one bar measure under its lines) it takes the page's accent and the others
   * the rest of the palette, so no two series share a colour.
   */
  function seriesColors(ctx, n, accentFirst) {
    var palette = ctx.theme.series;
    var first = accentFirst ? ctx.theme.single || palette[0] : null;
    var rest = palette.filter(function (col) { return col !== first; });
    var out = [];
    for (var i = 0; i < n; i++) out.push(i === 0 && first ? first : rest[(first ? i - 1 : i) % rest.length]);
    return out;
  }

  /** The colours split-colors may name: the page's palette, grey, its accent and its tones. */
  var SPLIT_COLORS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 'neutral', 'accent', 'good', 'bad', 'warn'];

  /**
   * Colours of a split bar's parts (n is two or more): the palette's for categories; for parts in an
   * order (bands of time, steps of a scale) shades of one colour, the lightest first.
   */
  function splitPalette(ctx, n, scale) {
    if (['accent', 'good', 'bad', 'warn'].indexOf(scale) < 0) return seriesColors(ctx, n, false);
    var out = [];
    for (var i = 0; i < n; i++) {
      out.push('color-mix(in srgb, var(--' + scale + ') ' + Math.round(25 + (75 * i) / (n - 1)) + '%, var(--surface))');
    }
    return out;
  }

  /** Rows in the order of their x column when it holds dates or numbers; otherwise as they come. */
  function inOrder(ctx, x, rows) {
    var kind = ctx.kind(x);
    if (kind !== 'date' && kind !== 'datetime' && kind !== 'number') return rows.slice();
    var key = function (r) {
      if (kind === 'number') return ctx.toNumber(r[x]);
      var d = parseDate(r[x]);
      return d ? d.getTime() : null;
    };
    return rows
      .map(function (r, i) { return { r: r, k: key(r), i: i }; })
      .sort(function (a, b) {
        // Rows without a value go last, in the order they came.
        if (a.k === null || b.k === null) return a.k === null ? (b.k === null ? a.i - b.i : 1) : -1;
        return a.k - b.k || a.i - b.i;
      })
      .map(function (e) { return e.r; });
  }

  // ---- pt-combo-chart ------------------------------------------------------

  define('pt-combo-chart', {
    render: function (ctx) {
      var table = ctx.data();
      var x = ctx.attr('x');
      var bars = ctx.list('bars');
      var lines = ctx.list('lines');
      var barLabels = ctx.list('bar-labels');
      var lineLabels = ctx.list('line-labels');
      addTitle(ctx);
      // Dates and numbers in their order; other categories as the rows come.
      var rows = inOrder(ctx, x, table.rows);
      var limit = ctx.number('limit', 0);
      var allCategories = rows.length;
      var limited = limit <= 0 && rows.length > BAR_LIMIT;
      if (limit > 0) rows = rows.slice(0, limit);
      else if (limited) rows = rows.slice(0, BAR_LIMIT);
      if (!rows.length) return empty(ctx);
      var format = fixFormat(ctx, ctx.attr('format'), rows);
      // Lines measured another way (a rate over amounts) get their own axis, at the right.
      var lineFormatAttr = ctx.attr('line-format');
      var dual = Boolean(lineFormatAttr) && lineFormatAttr !== ctx.attr('format');
      var lineFormat = dual ? fixFormat(ctx, lineFormatAttr, rows) : format;
      if (format === null || lineFormat === null) return mixedCurrencies(ctx);
      var chart = startChart(ctx);
      if (!chart) return;
      var c = ctx.theme.color;
      var categories = categoryLabels(ctx, x, rows);
      var colors = seriesColors(ctx, bars.length + lines.length, bars.length === 1);
      var described = [];
      var series = [];
      bars.forEach(function (col, i) {
        var data = rows.map(function (r) { return ctx.toNumber(r[col]); });
        described.push({ name: barLabels[i] || col, data: data, format: format });
        series.push({
          name: chartText(barLabels[i] || col),
          type: 'bar',
          yAxisIndex: 0,
          color: colors[i],
          barMaxWidth: 28,
          barGap: '12%',
          barCategoryGap: '38%',
          data: data,
          itemStyle: { borderRadius: [2, 2, 0, 0] },
          emphasis: { focus: 'series' },
          tooltip: { valueFormatter: function (v) { return ctx.format(v, format); } },
        });
      });
      lines.forEach(function (col, i) {
        var data = rows.map(function (r) { return ctx.toNumber(r[col]); });
        described.push({ name: lineLabels[i] || col, data: data, format: lineFormat });
        series.push({
          name: chartText(lineLabels[i] || col),
          type: 'line',
          yAxisIndex: dual ? 1 : 0,
          color: colors[bars.length + i],
          data: data,
          symbol: 'circle',
          symbolSize: 6,
          showSymbol: rows.length <= 31,
          lineStyle: { width: 2 },
          z: 3,
          emphasis: { focus: 'series' },
          tooltip: { valueFormatter: function (v) { return ctx.format(v, lineFormat); } },
        });
      });
      var axis = function (fmt, position, grid) {
        return {
          type: 'value',
          position: position,
          axisLabel: { formatter: axisFormat(ctx, fmt), color: c.muted, hideOverlap: true },
          splitLine: { show: grid, lineStyle: { color: c.line } },
        };
      };
      var option = baseOption(ctx);
      option.xAxis = {
        type: 'category',
        data: categories.map(chartText),
        axisLine: { lineStyle: { color: c.line } },
        axisTick: { show: false },
        axisLabel: { color: c.muted, hideOverlap: true },
      };
      // The right axis draws no grid of its own: two grids on one chart read as one wrong scale.
      option.yAxis = dual ? [axis(format, 'left', true), axis(lineFormat, 'right', false)] : axis(format, 'left', true);
      option.series = series;
      option.legend = legend(ctx);
      option.grid.top = 36;
      option.tooltip.trigger = 'axis';
      option.tooltip.axisPointer = { type: 'shadow', shadowStyle: { color: c.line, opacity: 0.35 } };
      chart.setOption(option);
      describe(ctx, chart, 'chart.combo', categories, described, format);
      pointsOnHover(ctx, chart, 'x', function (i) {
        return rows[i] ? { label: categories[i], column: bars.concat(lines).join(','), row: rows[i] } : null;
      });
      if (limited) {
        var more = document.createElement('div');
        more.className = 'pt-chart-note';
        more.textContent = ctx.t('chart.limited', { n: ctx.format(rows.length, 'int'), total: ctx.format(allCategories, 'int') });
        ctx.el.appendChild(more);
      }
      truncatedNote(ctx, table);
      return function () { chart.dispose(); };
    },
  });

  // ---- pt-sparkline --------------------------------------------------------

  var SVG = 'http://www.w3.org/2000/svg';

  /** Draws a trend line (and its area) to fit width × height, with its last point marked. */
  function drawSpark(svg, points, slots, width, height, color, area) {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    var pad = 3;
    var min = Infinity;
    var max = -Infinity;
    points.forEach(function (p) {
      if (p.v < min) min = p.v;
      if (p.v > max) max = p.v;
    });
    var step = slots > 1 ? (width - pad * 2) / (slots - 1) : 0;
    var xy = points.map(function (p) {
      // A line that never moves is drawn through the middle.
      var y = max === min ? height / 2 : pad + (height - pad * 2) * (1 - (p.v - min) / (max - min));
      return [pad + p.i * step, y];
    });
    var d = xy.map(function (q, i) { return (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1); }).join(' ');
    if (area) {
      var fill = document.createElementNS(SVG, 'path');
      var bottom = (height - pad).toFixed(1);
      fill.setAttribute('d', d + ' L' + xy[xy.length - 1][0].toFixed(1) + ' ' + bottom + ' L' + xy[0][0].toFixed(1) + ' ' + bottom + ' Z');
      fill.setAttribute('fill', color);
      fill.setAttribute('fill-opacity', '0.12');
      svg.appendChild(fill);
    }
    var line = document.createElementNS(SVG, 'path');
    line.setAttribute('d', d);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', '1.75');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('stroke-linecap', 'round');
    svg.appendChild(line);
    var end = xy[xy.length - 1];
    var dot = document.createElementNS(SVG, 'circle');
    dot.setAttribute('cx', end[0].toFixed(1));
    dot.setAttribute('cy', end[1].toFixed(1));
    dot.setAttribute('r', '2.75');
    dot.setAttribute('fill', color);
    svg.appendChild(dot);
  }

  define('pt-sparkline', {
    render: function (ctx) {
      var table = ctx.data();
      var x = ctx.attr('x');
      var y = ctx.attr('y');
      var agg = ctx.attr('aggregate') || 'last';
      var format = ctx.attr('format');
      var rows = inOrder(ctx, x, table.rows);
      var points = [];
      rows.forEach(function (r, i) {
        var v = ctx.toNumber(r[y]);
        if (v !== null) points.push({ i: i, v: v, row: r });
      });
      var value = ctx.aggregate(rows.map(function (r) { return r[y]; }), agg);
      var covered = agg === 'first' ? rows.slice(0, 1) : agg === 'last' ? rows.slice(-1) : rows;
      var card = document.createElement('div');
      card.className = 'kpi pt-spark';
      var label = document.createElement('span');
      label.className = 'kpi-label';
      label.textContent = ctx.attr('label') || '';
      var number = document.createElement('span');
      number.className = 'kpi-value';
      number.textContent = ctx.format(value, format, covered);
      card.appendChild(label);
      card.appendChild(number);
      // A trend of amounts in several currencies means nothing: the figure says so and no line is drawn.
      var mixed = currenciesOf(ctx, format, rows).length > 1;
      var svg = null;
      if (points.length >= 2 && !mixed) {
        var first = points[0];
        var last = points[points.length - 1];
        var dateLabel = dateLabels(ctx, x, rows.map(function (r) { return r[x]; }));
        var from = first.row[x] === null || first.row[x] === undefined ? '–' : dateLabel ? dateLabel(first.row[x]) : String(first.row[x]);
        var since = ctx.t('spark.since', { from: from });
        var d = delta(ctx, last.v, first.v, ctx.attr('better') || 'none', format, [last.row], since, ctx.attr('change'));
        if (d) {
          var compare = document.createElement('span');
          compare.className = 'kpi-compare';
          compare.appendChild(d);
          var vs = document.createElement('span');
          vs.textContent = ' ' + since;
          // The change already says it in words.
          vs.setAttribute('aria-hidden', 'true');
          compare.appendChild(vs);
          card.appendChild(compare);
        }
        svg = document.createElementNS(SVG, 'svg');
        svg.setAttribute('class', 'pt-spark-line');
        var height = Math.max(20, Math.min(ctx.number('height', 40), 160));
        svg.setAttribute('height', String(height));
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', ctx.t('spark.aria', {
          label: ctx.attr('label') || y,
          n: ctx.format(points.length, 'int'),
          first: ctx.format(first.v, format, [first.row]),
          last: ctx.format(last.v, format, [last.row]),
        }));
        card.appendChild(svg);
        var color = ctx.theme.single || ctx.theme.series[0];
        var area = ctx.bool('area', false);
        var draw = function () {
          // Drawn at its real width, so the line keeps its thickness and the last point stays round.
          var width = Math.max(40, Math.round(svg.getBoundingClientRect().width || card.clientWidth || 160));
          drawSpark(svg, points, rows.length, width, height, color, area);
        };
        ctx.onResize(draw);
        // Drawn once the card is on the page, where it has a width.
        ctx.el.appendChild(card);
        draw();
      } else {
        ctx.el.appendChild(card);
      }
      if (!mixed) fitFigure(ctx, number, value, format, covered);
      // A sum or an average over a cut-off data source, or a trend of part of it, is not the whole.
      var cut = truncatedNote(ctx, table, agg !== 'first' && agg !== 'last', 'span');
      if (cut) card.appendChild(cut);
      if (ctx.mark && covered.length) ctx.mark(card, { label: ctx.attr('label') || y, column: y, row: covered[covered.length - 1] });
    },
  });

  // ---- pt-progress ---------------------------------------------------------

  /** Bars a progress list shows at most. */
  var PROGRESS_LIMIT = 30;

  /** One bar of progress: a group's value against its goal, or against a limit it should stay under. */
  function progressItem(ctx, group, o) {
    var rows = group.rows;
    var item = document.createElement('div');
    item.className = 'pt-progress-item';
    var head = document.createElement('div');
    head.className = 'pt-progress-head';
    var name = document.createElement('span');
    name.className = 'pt-progress-label';
    name.textContent = group.label;
    var figure = document.createElement('span');
    figure.className = 'pt-progress-figure';
    head.appendChild(name);
    head.appendChild(figure);
    item.appendChild(head);
    var v = ctx.toNumber(ctx.aggregate(rows.map(function (r) { return r[o.value]; }), o.agg));
    var g = o.goal ? ctx.toNumber(ctx.aggregate(rows.map(function (r) { return r[o.goal]; }), o.goalAgg)) : o.target;
    var show = function (n) { return ctx.format(n, o.format, rows); };
    // Amounts in several currencies are not added up, so there is no progress to show.
    if (currenciesOf(ctx, o.format, rows).length > 1) {
      figure.textContent = ctx.t('money.mixed');
      return item;
    }
    if (v === null || !(g > 0)) {
      figure.textContent = v === null ? '–' : show(v);
      var none = document.createElement('div');
      none.className = 'pt-progress-foot';
      none.textContent = ctx.t('progress.noGoalValue');
      item.appendChild(none);
      return item;
    }
    figure.textContent = ctx.t('progress.of', { value: show(v), goal: show(g) });
    var ratio = v / g;
    var pct = ctx.format(ratio, 'ratio');
    var track = document.createElement('div');
    track.className = 'pt-progress-track';
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    track.setAttribute('aria-valuenow', String(Math.round(Math.max(0, Math.min(ratio, 1)) * 100)));
    track.setAttribute('aria-valuetext', ctx.t('progress.aria', { pct: pct }));
    track.setAttribute('aria-label', group.label || o.value);
    var overLimit = o.limit && ratio > 1;
    if (o.ring) {
      // A ring that closes as the goal is reached, the share in its middle, above the name.
      item.classList.add('is-ring');
      track.className = 'pt-progress-ring';
      var svg = document.createElementNS(SVG, 'svg');
      svg.setAttribute('viewBox', '0 0 80 80');
      svg.setAttribute('aria-hidden', 'true');
      var around = 2 * Math.PI * 34;
      /** @type {[string, number][]} */ ([['pt-progress-ring-ground', around], ['pt-progress-ring-fill' + (overLimit ? ' bad' : ''), Math.max(0, Math.min(ratio, 1)) * around]]).forEach(function (p) {
        var circle = document.createElementNS(SVG, 'circle');
        circle.setAttribute('class', p[0]);
        circle.setAttribute('cx', '40');
        circle.setAttribute('cy', '40');
        circle.setAttribute('r', '34');
        circle.setAttribute('stroke-dasharray', p[1].toFixed(2) + ' ' + around.toFixed(2));
        circle.setAttribute('transform', 'rotate(-90 40 40)');
        svg.appendChild(circle);
      });
      track.appendChild(svg);
      var middle = make('span', 'pt-progress-ring-share', ctx.format(ratio, 'ratio'));
      middle.setAttribute('aria-hidden', 'true');
      track.appendChild(middle);
      item.insertBefore(track, head);
    } else {
      var fill = document.createElement('div');
      fill.className = 'pt-progress-fill';
      fill.style.width = Math.max(0, Math.min(ratio, 1)) * 100 + '%';
      if (overLimit) fill.classList.add('bad');
      track.appendChild(fill);
      item.appendChild(track);
    }
    var foot = document.createElement('div');
    foot.className = 'pt-progress-foot';
    var share = document.createElement('strong');
    share.textContent = pct;
    var status = document.createElement('span');
    // Each state has its sign as well as its colour.
    if (o.limit) {
      status.textContent = overLimit ? '⚠︎ ' + ctx.t('progress.limitOver', { value: show(v - g) }) : ctx.t('progress.limitLeft', { value: show(g - v) });
      if (overLimit) status.className = 'bad';
    } else if (ratio >= 1) {
      status.textContent = '✓ ' + ctx.t('progress.reached') + (ratio > 1 ? ' · ' + ctx.t('progress.over', { value: show(v - g) }) : '');
      status.className = 'good';
    } else {
      status.textContent = ctx.t('progress.left', { value: show(g - v) });
    }
    foot.appendChild(share);
    // A space as well as the gap of the layout, so the share and the state read apart when copied or spoken.
    foot.appendChild(document.createTextNode(' '));
    foot.appendChild(status);
    item.appendChild(foot);
    if (ctx.mark) ctx.mark(item, { label: group.label || o.value, column: o.value, row: rows[0] });
    return item;
  }

  define('pt-progress', {
    render: function (ctx) {
      var table = ctx.data();
      var target = ctx.number('target', NaN);
      var o = {
        value: ctx.attr('value'),
        goal: ctx.attr('goal'),
        target: target,
        agg: ctx.attr('aggregate') || 'sum',
        goalAgg: ctx.attr('goal-aggregate') || 'first',
        format: ctx.attr('format'),
        limit: ctx.attr('better') === 'down',
        ring: ctx.attr('shape') === 'ring',
      };
      if (!o.goal && !(target > 0)) fail(ctx, 'progress.noGoal');
      addTitle(ctx);
      if (!table.rows.length) return empty(ctx);
      var by = ctx.attr('by');
      var groups = [];
      if (by) {
        var index = new Map();
        table.rows.forEach(function (r) {
          var key = r[by] === null || r[by] === undefined || r[by] === '' ? '–' : String(r[by]);
          var group = index.get(key);
          if (!group) {
            group = { label: key, rows: [] };
            index.set(key, group);
            groups.push(group);
          }
          group.rows.push(r);
        });
      } else {
        groups.push({ label: ctx.attr('label') || '', rows: table.rows });
      }
      var list = document.createElement('div');
      list.className = 'pt-progress-list' + (o.ring ? ' is-rings' : '');
      groups.slice(0, PROGRESS_LIMIT).forEach(function (group) { list.appendChild(progressItem(ctx, group, o)); });
      ctx.el.appendChild(list);
      if (groups.length > PROGRESS_LIMIT) {
        var more = document.createElement('div');
        more.className = 'pt-chart-note';
        more.textContent = ctx.t('progress.limited', { n: ctx.format(PROGRESS_LIMIT, 'int'), total: ctx.format(groups.length, 'int') });
        ctx.el.appendChild(more);
      }
      truncatedNote(ctx, table, true);
    },
  });

  // ---- pt-pivot ------------------------------------------------------------

  /** Rows a pivot table shows at most. */
  var PIVOT_ROWS = 500;

  /** A theme colour (#rrggbb or #rgb) made see-through: the shade of a cell over any background. */
  function tint(color, alpha) {
    var hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color).trim());
    if (!hex) return '';
    var h = hex[1].length === 3 ? hex[1].replace(/./g, '$&$&') : hex[1];
    var n = parseInt(h, 16);
    return 'rgba(' + (n >> 16) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + alpha.toFixed(3) + ')';
  }

  define('pt-pivot', {
    render: function (ctx) {
      var table = ctx.data();
      var rowCols = ctx.list('rows');
      var colCol = ctx.attr('columns');
      var valueCol = ctx.attr('value');
      var agg = ctx.attr('aggregate') || 'sum';
      var format = ctx.attr('format');
      var showTotals = ctx.bool('totals', true);
      var heat = ctx.bool('heat', false);
      var maxCols = Math.max(1, ctx.number('max-columns', 24));
      var sort = ctx.attr('sort') || 'none';
      // subtotals: with two or more row columns, a row after each value of the first that adds it up.
      var subtotals = ctx.bool('subtotals', false) && rowCols.length > 1;
      var headers = ctx.list('headers');
      var titleEl = addTitle(ctx);
      if (!table.rows.length) return empty(ctx);
      var name = function (v) { return v === null || v === undefined || v === '' ? '–' : String(v); };
      var valuesOf = function (rows) { return ctx.aggregate(rows.map(function (r) { return r[valueCol]; }), agg); };
      // Columns in the order of the dates or numbers they hold, or as they come.
      var colKeys = [];
      var seen = new Set();
      inOrder(ctx, colCol, table.rows).forEach(function (r) {
        var k = name(r[colCol]);
        if (!seen.has(k)) {
          seen.add(k);
          colKeys.push(k);
        }
      });
      var kept = colKeys.slice(0, maxCols);
      var keptSet = new Set(kept);
      var dateLabel = dateLabels(ctx, colCol, kept);
      var colLabel = function (k) { return dateLabel && k !== '–' ? dateLabel(k) : k; };
      // One row per combination of the row columns; each cell keeps the rows it combines.
      var groups = [];
      var byKey = new Map();
      var colRows = new Map();
      table.rows.forEach(function (r) {
        var parts = rowCols.map(function (c) { return name(r[c]); });
        var key = JSON.stringify(parts);
        var group = byKey.get(key);
        if (!group) {
          group = { parts: parts, cells: new Map(), rows: [] };
          byKey.set(key, group);
          groups.push(group);
        }
        group.rows.push(r);
        var ck = name(r[colCol]);
        if (!colRows.has(ck)) colRows.set(ck, []);
        colRows.get(ck).push(r);
        if (!keptSet.has(ck)) return;
        if (!group.cells.has(ck)) group.cells.set(ck, []);
        group.cells.get(ck).push(r);
      });
      // Totals count every row of the data, also those of columns left out.
      groups.forEach(function (group) { group.total = valuesOf(group.rows); });
      if (sort === 'total') {
        groups.sort(function (a, b) { return (ctx.toNumber(b.total) || 0) - (ctx.toNumber(a.total) || 0); });
      } else if (sort === 'label') {
        groups.sort(function (a, b) { return a.parts.join(' ').localeCompare(b.parts.join(' '), ctx.locale, { numeric: true }); });
      }
      // With subtotals, the rows of each first value together, in the order they were sorted to
      // (by its total, when sorted by total); each block ends with its subtotal.
      var blocks = null;
      if (subtotals) {
        var byFirst = new Map();
        groups.forEach(function (group) {
          var k = group.parts[0];
          if (!byFirst.has(k)) byFirst.set(k, { key: k, groups: [], rows: [] });
          var block = byFirst.get(k);
          block.groups.push(group);
          block.rows = block.rows.concat(group.rows);
        });
        blocks = Array.from(byFirst.values());
        blocks.forEach(function (b) { b.total = valuesOf(b.rows); });
        if (sort === 'total') blocks.sort(function (a, b) { return (ctx.toNumber(b.total) || 0) - (ctx.toNumber(a.total) || 0); });
        groups = blocks.reduce(function (acc, b) { return acc.concat(b.groups); }, []);
      }
      var shown = groups.slice(0, PIVOT_ROWS);
      var cellValue = function (rows) { return rows ? valuesOf(rows) : null; };
      // Heat: cells shaded from the smallest to the largest of them, so close values still read apart;
      // empty cells and totals stay plain.
      var low = Infinity;
      var high = -Infinity;
      if (heat) {
        shown.forEach(function (group) {
          kept.forEach(function (k) {
            var rows = group.cells.get(k);
            var n = rows ? ctx.toNumber(cellValue(rows)) : null;
            if (n === null) return;
            if (n < low) low = n;
            if (n > high) high = n;
          });
        });
      }
      var accent = ctx.theme.color.accent;
      var wrap = document.createElement('div');
      wrap.className = 'pt-table pt-pivot';
      var tableEl = document.createElement('table');
      if (titleEl) tableEl.setAttribute('aria-labelledby', titleEl.id);
      var thead = document.createElement('thead');
      var headRow = document.createElement('tr');
      var th = function (text, cls, scope) {
        var cell = document.createElement('th');
        cell.textContent = text;
        if (cls) cell.className = cls;
        cell.setAttribute('scope', scope || 'col');
        return cell;
      };
      rowCols.forEach(function (c, i) { headRow.appendChild(th(headers[i] || c)); });
      kept.forEach(function (k) { headRow.appendChild(th(colLabel(k), 'num')); });
      if (showTotals) headRow.appendChild(th(ctx.t('pivot.total'), 'num pt-pivot-total'));
      thead.appendChild(headRow);
      tableEl.appendChild(thead);
      var tbody = document.createElement('tbody');
      var shownSet = new Set(shown);
      /** The subtotal row of a block: every row of its first value, also those not shown. */
      var subtotalRow = function (block) {
        var tr = document.createElement('tr');
        tr.className = 'pt-pivot-subtotal';
        var label = th(ctx.t('pivot.subtotal', { name: block.key }), '', 'row');
        label.colSpan = rowCols.length;
        tr.appendChild(label);
        kept.forEach(function (k) {
          var rows = block.rows.filter(function (r) { return name(r[colCol]) === k; });
          var td = document.createElement('td');
          td.className = 'num';
          if (rows.length) td.textContent = ctx.format(valuesOf(rows), format, rows);
          tr.appendChild(td);
        });
        if (showTotals) {
          var total = document.createElement('td');
          total.className = 'num pt-pivot-total';
          total.textContent = ctx.format(block.total, format, block.rows);
          tr.appendChild(total);
        }
        return tr;
      };
      var lastOf = new Map();
      if (blocks) blocks.forEach(function (b) { lastOf.set(b.groups[b.groups.length - 1], b); });
      shown.forEach(function (group) {
        var tr = document.createElement('tr');
        group.parts.forEach(function (part, i) {
          if (i === 0) tr.appendChild(th(part, '', 'row'));
          else {
            var td = document.createElement('td');
            td.textContent = part;
            tr.appendChild(td);
          }
        });
        kept.forEach(function (k) {
          var td = document.createElement('td');
          td.className = 'num';
          var rows = group.cells.get(k);
          if (rows) {
            var v = cellValue(rows);
            td.textContent = ctx.format(v, format, rows);
            var n = ctx.toNumber(v);
            if (heat && n !== null && high > -Infinity) {
              // All cells alike: one middle shade.
              var share = high > low ? (n - low) / (high - low) : 0.5;
              td.style.backgroundColor = tint(accent, 0.06 + share * 0.3);
            }
            if (ctx.mark) ctx.mark(td, { label: group.parts.join(' · ') + ' · ' + colLabel(k), column: valueCol, row: rows[0] });
          }
          tr.appendChild(td);
        });
        if (showTotals) {
          var total = document.createElement('td');
          total.className = 'num pt-pivot-total';
          total.textContent = ctx.format(group.total, format, group.rows);
          tr.appendChild(total);
        }
        tbody.appendChild(tr);
        var block = lastOf.get(group);
        if (block) tbody.appendChild(subtotalRow(block));
      });
      // A block cut by the row limit still ends with its subtotal.
      if (blocks && shown.length) {
        var lastBlock = blocks.filter(function (b) { return b.groups.some(function (g) { return shownSet.has(g); }); }).pop();
        if (lastBlock && !shownSet.has(lastBlock.groups[lastBlock.groups.length - 1])) tbody.appendChild(subtotalRow(lastBlock));
      }
      tableEl.appendChild(tbody);
      if (showTotals) {
        var tfoot = document.createElement('tfoot');
        var footRow = document.createElement('tr');
        var label = th(ctx.t('pivot.total'), '', 'row');
        if (rowCols.length > 1) label.colSpan = rowCols.length;
        footRow.appendChild(label);
        kept.forEach(function (k) {
          var td = document.createElement('td');
          td.className = 'num';
          var rows = colRows.get(k) || [];
          td.textContent = ctx.format(valuesOf(rows), format, rows);
          footRow.appendChild(td);
        });
        var grand = document.createElement('td');
        grand.className = 'num pt-pivot-total';
        grand.textContent = ctx.format(valuesOf(table.rows), format, table.rows);
        footRow.appendChild(grand);
        tfoot.appendChild(footRow);
        tableEl.appendChild(tfoot);
      }
      var scroll = scrollable(ctx, tableEl, titleEl);
      capHeight(ctx, scroll.frame);
      wrap.appendChild(scroll.frame);
      ctx.el.appendChild(wrap);
      scroll.update();
      if (colKeys.length > kept.length) {
        var cols = document.createElement('div');
        cols.className = 'pt-chart-note';
        cols.textContent = ctx.t('pivot.columnsLimited', { n: ctx.format(kept.length, 'int'), total: ctx.format(colKeys.length, 'int') });
        ctx.el.appendChild(cols);
      }
      if (groups.length > shown.length) {
        var more = document.createElement('div');
        more.className = 'pt-chart-note';
        more.textContent = ctx.t('pivot.rowsLimited', { n: ctx.format(shown.length, 'int'), total: ctx.format(groups.length, 'int') });
        ctx.el.appendChild(more);
      }
      truncatedNote(ctx, table, true);
    },
  });
  // ---- shared by the charts below -------------------------------------------

  /** A value as a category name: a dash for an empty one. */
  function nameOf(v) {
    return v === null || v === undefined || v === '' ? '–' : String(v);
  }

  /** Text for a tooltip, which ECharts reads as HTML: whatever the data says is shown as text. */
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** Dark or light text, whichever reads better on a colour (#rrggbb). */
  function textOn(color) {
    var hex = /^#([0-9a-f]{6})$/i.exec(String(color).trim());
    if (!hex) return '#15171b';
    var n = parseInt(hex[1], 16);
    var lin = function (c) {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    var l = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    // Contrast against near-black and white: the larger wins.
    return (l + 0.05) / 0.0526 >= 1.05 / (l + 0.05) ? '#15171b' : '#ffffff';
  }

  /** The chart in words for a screen reader. */
  function said(chart, text) {
    chart.getDom().setAttribute('aria-label', text);
  }

  /** A note under a chart (what it leaves out). */
  function note(ctx, text) {
    var p = document.createElement('div');
    p.className = 'pt-chart-note';
    p.textContent = text;
    ctx.el.appendChild(p);
  }

  /**
   * A scale of shades from the page's soft accent to its accent, with its two
   * ends in numbers under the chart: the value of a cell is also in its
   * tooltip, and in the cell itself when there are few.
   */
  function shadeScale(ctx, min, max, format) {
    var c = ctx.theme.color;
    var fmt = axisFormat(ctx, format);
    var s = scaleOf(ctx, min, max);
    return {
      type: 'continuous',
      min: s.min,
      max: s.max,
      // Its two ends in numbers, beside the bar of shades.
      text: [fmt(s.max), fmt(s.min)],
      calculable: false,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      itemWidth: 10,
      itemHeight: 140,
      inRange: { color: s.colors },
      textStyle: { color: c.muted, fontSize: 11 },
      formatter: function (v) { return fmt(v); },
    };
  }

  /**
   * The shades a range of values is drawn in: from the soft accent to the accent;
   * or, when the values cross zero (a profit and loss, a change), from the
   * signal colour through the surface to the accent, even around zero, so a
   * loss never reads as a small gain.
   */
  function scaleOf(ctx, min, max) {
    var c = ctx.theme.color;
    if (min < 0 && max > 0) {
      var m = Math.max(-min, max);
      return { min: -m, max: m, colors: [c.bad, c.surface, c.accent] };
    }
    return { min: min, max: max > min ? max : min + 1, colors: [c.accentSoft, c.accent] };
  }

  /** The colour a value gets on a scale (as the chart's shades interpolate it), as #rrggbb; null when a colour is not #rrggbb. */
  function colorOn(scale, v) {
    var rgb = scale.colors.map(function (col) {
      var m = /^#([0-9a-f]{6})$/i.exec(String(col).trim());
      if (!m) return null;
      var n = parseInt(m[1], 16);
      return [n >> 16, (n >> 8) & 255, n & 255];
    });
    if (rgb.some(function (x) { return x === null; })) return null;
    var t = Math.min(1, Math.max(0, shareOf(v, scale.min, scale.max))) * (rgb.length - 1);
    var i = Math.min(rgb.length - 2, Math.floor(t));
    var f = t - i;
    var mix = rgb[i].map(function (a, k) { return Math.round(a + (rgb[i + 1][k] - a) * f); });
    return '#' + mix.map(function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
  }

  /** The share of the way from min to max, 0 to 1. */
  function shareOf(v, min, max) {
    return max > min ? (v - min) / (max - min) : 0.5;
  }

  /** A round step near a size: 1, 2 or 5 times a power of ten. */
  function niceStep(size) {
    if (!(size > 0)) return 1;
    var power = Math.pow(10, Math.floor(Math.log10(size)));
    var f = size / power;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * power;
  }

  /** The first rows, and "Other" with the sum of the rest, past a limit. */
  function keepLargest(ctx, items, limit) {
    if (items.length <= limit) return items;
    var kept = items.slice(0, limit - 1);
    var rest = items.slice(limit - 1).reduce(function (acc, item) { return acc + item.value; }, 0);
    kept.push({ name: ctx.t('chart.other'), value: rest, other: true });
    return kept;
  }

  // ---- pt-treemap ------------------------------------------------------------

  var TREEMAP_LIMIT = 30;

  define('pt-treemap', {
    render: function (ctx) {
      var table = ctx.data();
      var groupCol = ctx.attr('group');
      var parentCol = ctx.attr('parent');
      var valueCol = ctx.attr('value');
      var format = ctx.attr('format');
      var limit = ctx.number('limit', TREEMAP_LIMIT);
      addTitle(ctx);
      // Areas show positive totals: a group whose total is zero or negative has no area. The chart
      // says how many were left out, so its shares are never read as shares of the whole.
      var rows = table.rows.filter(function (r) { return ctx.toNumber(r[valueCol]) !== null; });
      if (!rows.length) return empty(ctx);
      format = fixFormat(ctx, format, rows);
      if (format === null) return mixedCurrencies(ctx);
      var leftOut = 0;
      var byValue = function (a, b) { return b.value - a.value; };
      var groupsOf = function (list) {
        var sums = new Map();
        list.forEach(function (r) {
          var k = nameOf(r[groupCol]);
          sums.set(k, (sums.get(k) || 0) + ctx.toNumber(r[valueCol]));
        });
        var all = Array.from(sums, function (e) { return { name: e[0], value: e[1] }; });
        var kept = all.filter(function (g) { return g.value > 0; });
        leftOut += all.length - kept.length;
        return kept.sort(byValue);
      };
      var nodes;
      if (parentCol) {
        var parents = new Map();
        rows.forEach(function (r) {
          var p = nameOf(r[parentCol]);
          if (!parents.has(p)) parents.set(p, []);
          parents.get(p).push(r);
        });
        nodes = Array.from(parents, function (e) {
          var groups = groupsOf(e[1]);
          if (!groups.length) return null;
          var children = keepLargest(ctx, groups, limit);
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
      var total = nodes.reduce(function (acc, n) { return acc + n.value; }, 0);
      var colors = seriesColors(ctx, nodes.length);
      var c = ctx.theme.color;
      var paint = function (node, color) {
        var fill = node.other ? ctx.theme.color.muted : color;
        return {
          name: chartText(node.name),
          value: node.value,
          itemStyle: { color: fill },
          label: { color: textOn(fill), opacity: 1 },
          children: node.children ? node.children.map(function (child) { return paint(child, color); }) : undefined,
        };
      };
      var chart = startChart(ctx);
      if (!chart) return;
      var option = baseOption(ctx);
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
        var path = (p.treePathInfo || []).slice(1).map(function (n) { return esc(n.name); }).join(' · ') || esc(p.name);
        return path + '<br>' + esc(ctx.format(p.value, format)) + ' · ' + esc(ctx.format(total ? p.value / total : 0, 'ratio'));
      };
      chart.setOption(option);
      var title = ctx.attr('title');
      said(chart, ctx.t('chart.treemap') + (title ? ': ' + title : '') + '. ' + ctx.t('chart.largest', {
        n: ctx.format(nodes.length, 'int'),
        list: nodes.slice(0, 5).map(function (n) { return n.name + ' ' + ctx.format(n.value, format) + ' (' + ctx.format(total ? n.value / total : 0, 'ratio') + ')'; }).join(', '),
      }) + '.');
      if (leftOut) note(ctx, ctx.t('treemap.leftOut', { n: ctx.format(leftOut, 'int') }));
      truncatedNote(ctx, table, true);
      return function () { chart.dispose(); };
    },
  });

  // ---- pt-sankey -------------------------------------------------------------

  var SANKEY_NODES = 60;

  define('pt-sankey', {
    render: function (ctx) {
      var table = ctx.data();
      var fromCol = ctx.attr('from');
      var toCol = ctx.attr('to');
      var valueCol = ctx.attr('value');
      var format = ctx.attr('format');
      addTitle(ctx);
      // One link per pair of stages; a stage that flows into itself is not a flow.
      var links = new Map();
      var names = [];
      var known = new Set();
      var add = function (n) {
        if (!known.has(n)) {
          known.add(n);
          names.push(n);
        }
      };
      table.rows.forEach(function (r) {
        var v = ctx.toNumber(r[valueCol]) || 0;
        var a = nameOf(r[fromCol]);
        var b = nameOf(r[toCol]);
        if (v <= 0 || a === b) return;
        add(a);
        add(b);
        var key = JSON.stringify([a, b]);
        var link = links.get(key);
        if (!link) links.set(key, { source: a, target: b, value: v });
        else link.value += v;
      });
      if (!links.size) return empty(ctx);
      format = fixFormat(ctx, format, table.rows);
      if (format === null) return mixedCurrencies(ctx);
      if (names.length > SANKEY_NODES) fail(ctx, 'sankey.tooMany', { n: ctx.format(names.length, 'int'), max: SANKEY_NODES });
      // Stages in order: a flow back to an earlier stage has no place to go.
      var into = new Map(names.map(function (n) { return [n, 0]; }));
      var out = new Map(names.map(function (n) { return [n, []]; }));
      links.forEach(function (l) {
        into.set(l.target, into.get(l.target) + 1);
        out.get(l.source).push(l);
      });
      var ready = names.filter(function (n) { return into.get(n) === 0; });
      var placed = 0;
      while (ready.length) {
        var n = ready.shift();
        placed++;
        out.get(n).forEach(function (l) {
          into.set(l.target, into.get(l.target) - 1);
          if (into.get(l.target) === 0) ready.push(l.target);
        });
      }
      if (placed < names.length) {
        var back = Array.from(links.values()).filter(function (l) { return into.get(l.target) > 0 && into.get(l.source) > 0; })[0] || links.values().next().value;
        fail(ctx, 'sankey.loop', { from: back.source, to: back.target });
      }
      var chart = startChart(ctx, 320);
      if (!chart) return;
      var c = ctx.theme.color;
      var colors = seriesColors(ctx, names.length);
      // The last stages (no flow out) are the outcomes: their names go inside the chart, left of
      // their node, where there is room, instead of past the right edge where they were cut off.
      // Every name is cut to a share of the width, so a long one never runs over the flows.
      var labelWidth = Math.max(72, Math.round((ctx.el.clientWidth || 600) * 0.3));
      var option = baseOption(ctx);
      option.series = [
        {
          type: 'sankey',
          data: names.map(function (n, i) {
            var node = { name: chartText(n), itemStyle: { color: colors[i], borderWidth: 0 } };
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
      var title = ctx.attr('title');
      var biggest = Array.from(links.values()).sort(function (a, b) { return b.value - a.value; }).slice(0, 5);
      said(chart, ctx.t('chart.sankey') + (title ? ': ' + title : '') + '. ' + ctx.t('sankey.aria', {
        n: ctx.format(names.length, 'int'),
        list: biggest.map(function (l) { return l.source + ' → ' + l.target + ' ' + ctx.format(l.value, format); }).join(', '),
      }) + '.');
      truncatedNote(ctx, table, true);
      return function () { chart.dispose(); };
    },
  });

  // ---- pt-scatter ------------------------------------------------------------

  var SCATTER_LIMIT = 3000;

  define('pt-scatter', {
    render: function (ctx) {
      var table = ctx.data();
      var x = ctx.attr('x');
      var y = ctx.attr('y');
      var labelCol = ctx.attr('label');
      var split = ctx.attr('series');
      var sizeCol = ctx.attr('size');
      var format = ctx.attr('format');
      var xFormat = ctx.attr('x-format') || format;
      addTitle(ctx);
      var rows = table.rows.filter(function (r) { return ctx.toNumber(r[x]) !== null && ctx.toNumber(r[y]) !== null; });
      if (!rows.length) return empty(ctx);
      // Past a few thousand points a cloud reads the same and only weighs on the page: the first ones, said.
      var allPoints = rows.length;
      if (rows.length > SCATTER_LIMIT) rows = rows.slice(0, SCATTER_LIMIT);
      format = fixFormat(ctx, format, rows);
      xFormat = fixFormat(ctx, xFormat, rows);
      if (format === null || xFormat === null) return mixedCurrencies(ctx);
      var maxSize = 0;
      if (sizeCol) rows.forEach(function (r) { maxSize = Math.max(maxSize, Math.abs(ctx.toNumber(r[sizeCol]) || 0)); });
      // Groups by the series column, the largest first; past eight, the rest together.
      var groups = new Map();
      rows.forEach(function (r) {
        var k = split ? nameOf(r[split]) : '';
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(r);
      });
      var names = Array.from(groups.keys()).sort(function (a, b) { return groups.get(b).length - groups.get(a).length; });
      var kept = names.length > MAX_LINES ? names.slice(0, MAX_LINES - 1) : names;
      var series = kept.map(function (k) { return { name: k, rows: groups.get(k) }; });
      if (names.length > kept.length) {
        series.push({ name: ctx.t('chart.other'), rows: names.slice(kept.length).reduce(function (acc, k) { return acc.concat(groups.get(k)); }, []) });
      }
      var chart = startChart(ctx, 320);
      if (!chart) return;
      var c = ctx.theme.color;
      var option = baseOption(ctx);
      if (series.length === 1) option.color = [ctx.theme.single || ctx.theme.series[0]];
      var axis = function (fmt, name) {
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
            var v = Math.abs(ctx.toNumber(p.data.row[sizeCol]) || 0);
            return 6 + Math.sqrt(v / maxSize) * 30;
          },
          itemStyle: { opacity: 0.78, borderColor: c.surface, borderWidth: 1 },
          emphasis: { focus: 'series' },
        };
      });
      if (series.length > 1) option.legend = legend(ctx);
      // x-line and y-line: a line across at a value, at the median or at the mean, to split the points in four.
      var cuts = [];
      var cut = function (attribute, column, label) {
        var asked = (ctx.attr(attribute) || '').trim();
        if (!asked) return;
        var values = rows.map(function (r) { return ctx.toNumber(r[column]); }).sort(function (a, b) { return a - b; });
        var value = asked === 'median' ? quantile(values, 0.5)
          : asked === 'mean' ? values.reduce(function (a, b) { return a + b; }, 0) / values.length
          : ctx.toNumber(asked);
        if (value === null) fail(ctx, 'scatter.line', { attribute: attribute, value: asked });
        var word = asked === 'median' ? ctx.t('box.median') + ' ' : asked === 'mean' ? ctx.t('scatter.mean') + ' ' : '';
        var text = word + ctx.format(value, column === x ? xFormat : format);
        var at = {};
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
        var r = p.data.row;
        var lines = [];
        if (labelCol) lines.push('<strong>' + esc(nameOf(r[labelCol])) + '</strong>');
        if (split) lines.push(esc(nameOf(r[split])));
        lines.push(esc((ctx.attr('x-label') || x) + ': ' + ctx.format(r[x], xFormat, r)));
        lines.push(esc((ctx.attr('y-label') || y) + ': ' + ctx.format(r[y], format, r)));
        if (sizeCol) lines.push(esc((ctx.attr('size-label') || sizeCol) + ': ' + ctx.format(r[sizeCol], ctx.attr('size-format'), r)));
        return lines.join('<br>');
      };
      chart.setOption(option);
      itemsOnHover(ctx, chart, function (p) {
        var r = p.data.row;
        return r ? { label: labelCol ? nameOf(r[labelCol]) : (ctx.attr('y-label') || y) + ' · ' + ctx.format(r[x], xFormat, r), column: y, row: r } : null;
      });
      var title = ctx.attr('title');
      said(chart, ctx.t('chart.scatter') + (title ? ': ' + title : '') + '. ' + ctx.t('scatter.aria', {
        n: ctx.format(rows.length, 'int'),
        x: ctx.attr('x-label') || x,
        y: ctx.attr('y-label') || y,
      }) + cuts.map(function (k) { return '; ' + k.said; }).join('') + '.');
      if (allPoints > rows.length) note(ctx, ctx.t('scatter.limited', { n: ctx.format(rows.length, 'int'), total: ctx.format(allPoints, 'int') }));
      truncatedNote(ctx, table);
      return function () { chart.dispose(); };
    },
  });

  // ---- pt-histogram ----------------------------------------------------------

  define('pt-histogram', {
    render: function (ctx) {
      var table = ctx.data();
      var col = ctx.attr('value');
      var format = ctx.attr('format');
      addTitle(ctx);
      var values = [];
      table.rows.forEach(function (r) {
        var v = ctx.toNumber(r[col]);
        if (v !== null) values.push(v);
      });
      if (!values.length) return empty(ctx);
      // Amounts in several currencies have no common scale to count them on.
      format = fixFormat(ctx, format, table.rows);
      if (format === null) return mixedCurrencies(ctx);
      var min = Math.min.apply(null, values);
      var max = Math.max.apply(null, values);
      // As many ranges as asked; else by the number of values (Sturges), from 5 to 30.
      var asked = Math.min(60, Math.max(0, Math.round(ctx.number('bins', 0))));
      var wanted = asked || Math.min(30, Math.max(5, Math.ceil(Math.log2(values.length) + 1)));
      var width = max > min ? niceStep((max - min) / wanted) : 1;
      var start = max > min ? Math.floor(min / width) * width : min;
      var count = max > min ? Math.max(1, Math.ceil((max - start) / width + 1e-9)) : 1;
      var counts = new Array(count).fill(0);
      values.forEach(function (v) {
        var i = max > min ? Math.min(count - 1, Math.floor((v - start) / width + 1e-9)) : 0;
        counts[i]++;
      });
      var edges = counts.map(function (_, i) { return [start + i * width, start + (i + 1) * width]; });
      var labels = edges.map(function (e) { return max > min ? ctx.t('histogram.range', { from: ctx.format(e[0], format), to: ctx.format(e[1], format) }) : ctx.format(min, format); });
      // Where a value falls on the axis of ranges: range i is centred on i and covers its width.
      var position = function (v) { return max > min ? (v - start) / width - 0.5 : 0; };
      // marks="median, p95": lines at those points of the values.
      var sorted = values.slice().sort(function (a, b) { return a - b; });
      /** @type {{ text: string, value: any, at: number, limit?: boolean, raised?: boolean }[]} */
      var marks = ctx.list('marks').map(function (item) {
        var m = /^p(\d{1,2}(?:\.\d+)?)$/i.exec(item);
        var value = item === 'median' ? quantile(sorted, 0.5)
          : item === 'mean' ? sorted.reduce(function (a, b) { return a + b; }, 0) / sorted.length
          : m ? quantile(sorted, Number(m[1]) / 100) : null;
        if (value === null) fail(ctx, 'histogram.mark', { item: item });
        var word = item === 'median' ? ctx.t('box.median') : item === 'mean' ? ctx.t('scatter.mean') : item.toLowerCase();
        return { text: word + ' ' + ctx.format(value, format), value: value, at: position(value) };
      });
      // limit="500": the ranges past it marked, and the share of rows past it said above the chart.
      var limit = ctx.number('limit', NaN);
      var under = ctx.attr('better') === 'up';
      /** @type {(i: number) => boolean} */
      var pastRange = function () { return false; };
      if (Number.isFinite(limit)) {
        var past = values.filter(function (v) { return under ? v < limit : v > limit; }).length;
        pastRange = function (i) { return under ? edges[i][1] <= limit : edges[i][0] >= limit; };
        var share = ctx.format(past / values.length, 'ratio');
        var says = make('p', 'pt-histogram-says' + (past ? ' bad' : ''), (past ? '⚠︎ ' : '') + ctx.t(under ? 'histogram.under' : 'histogram.over', { share: share, n: ctx.format(past, 'int'), limit: ctx.format(limit, format) }));
        ctx.el.appendChild(says);
        marks.push({ text: (ctx.attr('limit-label') || ctx.t('chart.limit')) + ' ' + ctx.format(limit, format), value: limit, at: position(limit), limit: true });
      }
      // A label whose line is within two ranges of the one before it goes up a line, so the two do not overlap.
      marks
        .slice()
        .sort(function (a, b) { return a.at - b.at; })
        .forEach(function (k, i, sorted) { k.raised = i > 0 && !sorted[i - 1].raised && k.at - sorted[i - 1].at < 2; });
      var chart = startChart(ctx);
      if (!chart) return;
      var c = ctx.theme.color;
      var option = baseOption(ctx);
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
        var p = ps.filter(function (q) { return q.seriesIndex === 0; })[0] || ps[0];
        return esc(labels[p.dataIndex]) + '<br>' + esc(ctx.t('histogram.rows', { n: ctx.format(p.value, 'int') })) + ' · ' + esc(ctx.format(p.value / values.length, 'ratio'));
      };
      chart.setOption(option);
      var top = 0;
      counts.forEach(function (n, i) { if (n > counts[top]) top = i; });
      var title = ctx.attr('title');
      said(chart, ctx.t('chart.histogram') + (title ? ': ' + title : '') + '. ' + ctx.t('histogram.aria', {
        n: ctx.format(values.length, 'int'),
        bins: ctx.format(count, 'int'),
        from: ctx.format(min, format),
        to: ctx.format(max, format),
        top: labels[top],
        count: ctx.format(counts[top], 'int'),
      }) + marks.map(function (k) { return '; ' + k.text; }).join('') + '.');
      truncatedNote(ctx, table, true);
      return function () { chart.dispose(); };
    },
  });

  // ---- pt-heatmap ------------------------------------------------------------

  var HEAT_X = 60;
  var HEAT_Y = 40;
  /** Up to this many cells say their value in the cell; more would be unreadable. */
  var HEAT_LABELS = 160;

  define('pt-heatmap', {
    render: function (ctx) {
      var table = ctx.data();
      var x = ctx.attr('x');
      var y = ctx.attr('y');
      var valueCol = ctx.attr('value');
      var agg = ctx.attr('aggregate') || 'sum';
      var format = ctx.attr('format');
      addTitle(ctx);
      if (!table.rows.length) return empty(ctx);
      format = fixFormat(ctx, format, table.rows);
      if (format === null) return mixedCurrencies(ctx);
      var keysOf = function (col) {
        var out = [];
        var seen = new Set();
        inOrder(ctx, col, table.rows).forEach(function (r) {
          var k = nameOf(r[col]);
          if (!seen.has(k)) {
            seen.add(k);
            out.push(k);
          }
        });
        return out;
      };
      var xsAll = keysOf(x);
      var ysAll = keysOf(y);
      var xs = xsAll.slice(0, ctx.number('max-x', HEAT_X));
      var ys = ysAll.slice(0, ctx.number('max-y', HEAT_Y));
      var xi = new Map(xs.map(function (k, i) { return [k, i]; }));
      var yi = new Map(ys.map(function (k, i) { return [k, i]; }));
      var cells = new Map();
      table.rows.forEach(function (r) {
        var a = xi.get(nameOf(r[x]));
        var b = yi.get(nameOf(r[y]));
        if (a === undefined || b === undefined) return;
        var key = a + ',' + b;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(r);
      });
      var data = [];
      var low = Infinity;
      var high = -Infinity;
      cells.forEach(function (rows, key) {
        var v = ctx.toNumber(ctx.aggregate(rows.map(function (r) { return r[valueCol]; }), agg));
        if (v === null) return;
        var at = key.split(',');
        data.push({ value: [Number(at[0]), Number(at[1]), v], rows: rows });
        if (v < low) low = v;
        if (v > high) high = v;
      });
      if (!data.length) return empty(ctx);
      var c = ctx.theme.color;
      var withLabels = data.length <= HEAT_LABELS;
      var scale = scaleOf(ctx, low, high);
      data.forEach(function (d) {
        // Each number in the colour that reads best on its own cell.
        var fill = colorOn(scale, d.value[2]);
        d.label = { color: fill ? textOn(fill) : c.ink };
      });
      var xLabel = dateLabels(ctx, x, xs);
      var yLabel = dateLabels(ctx, y, ys);
      var showX = function (k) { return xLabel && k !== '–' ? xLabel(k) : k; };
      var showY = function (k) { return yLabel && k !== '–' ? yLabel(k) : k; };
      var n = ctx.number('height', 0);
      var chart = startChart(ctx);
      if (!chart) return;
      // Without a height, rows of about 26 pixels.
      if (!n) chart.getDom().style.height = Math.max(200, ys.length * 26 + 90) + 'px';
      chart.resize();
      var category = function (list, show) {
        return {
          type: 'category',
          data: list.map(function (k) { return chartText(show(k)); }),
          splitArea: { show: false },
          axisLine: { lineStyle: { color: c.line } },
          axisTick: { show: false },
          axisLabel: { color: c.muted, hideOverlap: true },
        };
      };
      var option = baseOption(ctx);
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
        var rows = p.data.rows || [];
        return rows.length ? { label: showY(ys[p.value[1]]) + ' · ' + showX(xs[p.value[0]]), column: valueCol, row: rows[0] } : null;
      });
      var top = data.reduce(function (a, b) { return b.value[2] > a.value[2] ? b : a; });
      var title = ctx.attr('title');
      said(chart, ctx.t('chart.heatmap') + (title ? ': ' + title : '') + '. ' + ctx.t('heatmap.aria', {
        x: ctx.format(xs.length, 'int'),
        y: ctx.format(ys.length, 'int'),
        low: ctx.format(low, format),
        high: ctx.format(high, format),
        at: showY(ys[top.value[1]]) + ' · ' + showX(xs[top.value[0]]),
      }) + '.');
      if (xs.length < xsAll.length || ys.length < ysAll.length) {
        note(ctx, ctx.t('heatmap.limited', { x: ctx.format(xs.length, 'int'), xs: ctx.format(xsAll.length, 'int'), y: ctx.format(ys.length, 'int'), ys: ctx.format(ysAll.length, 'int') }));
      }
      truncatedNote(ctx, table, true);
      return function () { chart.dispose(); };
    },
  });

  // ---- pt-calendar -----------------------------------------------------------

  var DAY_MS = 86400000;
  /** A calendar shows at most a year: its last 371 days (53 weeks). */
  var CALENDAR_DAYS = 371;

  define('pt-calendar', {
    render: function (ctx) {
      var table = ctx.data();
      var dateCol = ctx.attr('date');
      var valueCol = ctx.attr('value');
      var agg = ctx.attr('aggregate') || 'sum';
      var format = ctx.attr('format');
      addTitle(ctx);
      var byDay = new Map();
      table.rows.forEach(function (r) {
        var d = parseDate(r[dateCol]);
        if (!d) return;
        var key = d.toISOString().slice(0, 10);
        if (!byDay.has(key)) byDay.set(key, []);
        byDay.get(key).push(r);
      });
      if (!byDay.size) return empty(ctx);
      format = fixFormat(ctx, format, table.rows);
      if (format === null) return mixedCurrencies(ctx);
      var days = Array.from(byDay.keys()).sort();
      var first = days[0];
      var last = days[days.length - 1];
      var from = first;
      var cut = (Date.parse(last) - Date.parse(first)) / DAY_MS >= CALENDAR_DAYS;
      if (cut) from = new Date(Date.parse(last) - (CALENDAR_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
      var data = [];
      var low = Infinity;
      var high = -Infinity;
      days.forEach(function (day) {
        if (day < from) return;
        var rows = byDay.get(day);
        var v = ctx.toNumber(ctx.aggregate(rows.map(function (r) { return r[valueCol]; }), agg));
        if (v === null) return;
        data.push({ value: [day, v], rows: rows });
        if (v < low) low = v;
        if (v > high) high = v;
      });
      if (!data.length) return empty(ctx);
      var c = ctx.theme.color;
      var weekday = new Intl.DateTimeFormat(ctx.locale, { weekday: 'narrow', timeZone: 'UTC' });
      var month = new Intl.DateTimeFormat(ctx.locale, { month: 'short', timeZone: 'UTC' });
      var full = new Intl.DateTimeFormat(ctx.locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
      // 7 January 2024 was a Sunday: the names start there, as ECharts reads them.
      var dayNames = [0, 1, 2, 3, 4, 5, 6].map(function (i) { return weekday.format(new Date(Date.UTC(2024, 0, 7 + i))); });
      var monthNames = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(function (i) { return month.format(new Date(Date.UTC(2024, i, 1))); });
      var chart = startChart(ctx);
      if (!chart) return;
      // A few days still read as a calendar: at least eight weeks are drawn, ending on the last day.
      var start = Date.parse(last) - (8 * 7 - 1) * DAY_MS < Date.parse(from) ? new Date(Date.parse(last) - (8 * 7 - 1) * DAY_MS).toISOString().slice(0, 10) : from;
      var weeks = Math.ceil((Date.parse(last) - Date.parse(start)) / DAY_MS / 7) + 2;
      var fixedHeight = ctx.number('height', 0) > 0;
      var narrowMonth = new Intl.DateTimeFormat(ctx.locale, { month: 'narrow', timeZone: 'UTC' });
      var narrowNames = monthNames.map(function (_, i) { return narrowMonth.format(new Date(Date.UTC(2024, i, 1))); });
      /** Square days as large as the width allows (8 to 18 px); months as one letter when the days are small. */
      function layout() {
        var cell = Math.max(8, Math.min(18, Math.floor((widthOf(chart) - 38) / weeks)));
        if (!fixedHeight) {
          chart.getDom().style.height = 7 * cell + 72 + 'px';
          chart.resize();
        }
        return { cell: cell, months: cell < 12 ? narrowNames : monthNames };
      }
      var sized = layout();
      var option = baseOption(ctx);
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
      var drawnCell = sized.cell;
      ctx.onResize(function () {
        var next = layout();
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
        var rows = p.data.rows || [];
        return rows.length ? { label: full.format(new Date(p.value[0] + 'T00:00:00Z')), column: valueCol, row: rows[0] } : null;
      });
      var top = data.reduce(function (a, b) { return b.value[1] > a.value[1] ? b : a; });
      var title = ctx.attr('title');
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

  // ---- pt-timeline -----------------------------------------------------------

  var TIMELINE_PEOPLE = 40;

  define('pt-timeline', {
    render: function (ctx) {
      var table = ctx.data();
      var personCol = ctx.attr('person');
      var startCol = ctx.attr('start');
      var endCol = ctx.attr('end');
      var labelCol = ctx.attr('label');
      var statusCol = ctx.attr('status');
      var progressCol = ctx.attr('progress');
      addTitle(ctx);
      var items = [];
      table.rows.forEach(function (r) {
        var s = parseDate(r[startCol]);
        if (!s) return;
        var e = endCol ? parseDate(r[endCol]) : null;
        items.push({ row: r, person: nameOf(r[personCol]), start: s.getTime(), end: Math.max(s.getTime(), e ? e.getTime() : s.getTime()) });
      });
      if (!items.length) return empty(ctx);
      // progress: the share done, 0 to 1 (or 0 to 100, when some value is over 1).
      if (progressCol) {
        var doneShares = items.map(function (it) { return ctx.toNumber(it.row[progressCol]); });
        var asPercent = doneShares.some(function (v) { return v !== null && v > 1; });
        items.forEach(function (it, i) { it.done = doneShares[i] === null ? null : Math.max(0, Math.min(1, asPercent ? doneShares[i] / 100 : doneShares[i])); });
      }
      // today="2026-12-09", a date from a filter, or "now" (the clock of whoever looks): a line across, and what is late.
      var todayAt = null;
      var asked = (ctx.attr('today') || '').trim();
      if (asked === 'now') {
        var now = new Date();
        // Dates are read as written, as if they were UTC: the clock's own date and time, written the same way.
        todayAt = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes());
      } else if (asked) {
        var todayDate = parseDate(asked);
        if (!todayDate) fail(ctx, 'timeline.today', { value: asked });
        todayAt = todayDate.getTime();
      }
      // Late: its end has passed and it is not done. Only known with progress.
      items.forEach(function (it) { it.late = todayAt !== null && it.done !== undefined && it.done !== null && it.done < 1 && it.end < todayAt; });
      var peopleAll = [];
      var seen = new Set();
      items.forEach(function (it) {
        if (!seen.has(it.person)) {
          seen.add(it.person);
          peopleAll.push(it.person);
        }
      });
      var people = peopleAll.slice(0, ctx.number('max-people', TIMELINE_PEOPLE));
      var lane = new Map(people.map(function (p, i) { return [p, i]; }));
      items = items.filter(function (it) { return lane.has(it.person); });
      // One colour per status (a legend says which), the largest eight; the rest together.
      var groups = new Map();
      items.forEach(function (it) {
        var k = statusCol ? nameOf(it.row[statusCol]) : '';
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(it);
      });
      var names = Array.from(groups.keys()).sort(function (a, b) { return groups.get(b).length - groups.get(a).length; });
      // statuses: the colours go by its order, so a status has the same colour whatever else the data has
      // (one person's day and another's); the ones it leaves out go together.
      var fixed = statusCol ? ctx.list('statuses') : [];
      var kept = fixed.length
        ? fixed.filter(function (k) { return groups.has(k); })
        : names.length > MAX_LINES ? names.slice(0, MAX_LINES - 1) : names;
      var series = kept.map(function (k) { return { name: k, items: groups.get(k) }; });
      var others = names.filter(function (k) { return kept.indexOf(k) < 0; });
      if (others.length) {
        series.push({ name: ctx.t('chart.other'), items: others.reduce(function (acc, k) { return acc.concat(groups.get(k)); }, []) });
      }
      var withTime = ctx.kind(startCol) === 'datetime' && items.some(function (it) { return it.start % DAY_MS !== 0 || it.end % DAY_MS !== 0; });
      var when = new Intl.DateTimeFormat(ctx.locale, withTime ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' } : { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
      // All in one day: the axis says the hours, the tooltip the day too.
      var oneDay = withTime && items.every(function (it) { return Math.floor(it.start / DAY_MS) === Math.floor(items[0].start / DAY_MS) && it.end - Math.floor(it.start / DAY_MS) * DAY_MS <= DAY_MS; });
      var axisWhen = oneDay ? new Intl.DateTimeFormat(ctx.locale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) : when;
      var echarts = /** @type {any} */ (ctx.libs.echarts);
      var chart = startChart(ctx);
      if (!chart) return;
      if (!ctx.attr('height')) {
        chart.getDom().style.height = Math.max(160, people.length * 32 + (series.length > 1 ? 96 : 64)) + 'px';
        chart.resize();
      }
      var c = ctx.theme.color;
      var colors = seriesColors(ctx, series.length, series.length === 1);
      if (fixed.length) {
        var palette = seriesColors(ctx, fixed.length, false);
        colors = series.map(function (s) {
          var at = fixed.indexOf(s.name);
          return at >= 0 ? palette[at] : c.muted;
        });
      }
      var option = baseOption(ctx);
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
      var bar = function (params, api) {
        var y = api.value(0);
        var a = api.coord([api.value(1), y]);
        var b = api.coord([api.value(2), y]);
        var height = api.size([0, 1])[1] * 0.56;
        var shape = { x: a[0], y: a[1] - height / 2, width: Math.max(b[0] - a[0], 3), height: height };
        var area = params.coordSys;
        var clip = function (s) {
          return echarts && echarts.graphic && echarts.graphic.clipRectByRect ? echarts.graphic.clipRectByRect(s, { x: area.x, y: area.y, width: area.width, height: area.height }) : s;
        };
        var clipped = clip(shape);
        if (!clipped) return null;
        clipped.r = 2;
        var style = api.style();
        var done = api.value(3);
        var late = api.value(4) === 1;
        if (!(done >= 0)) return { type: 'rect', transition: ['shape'], shape: clipped, style: style };
        // With progress: the whole bar light, the part done in full, and a late one outlined in the signal colour.
        var children = [{ type: 'rect', shape: clipped, style: Object.assign({}, style, { opacity: 0.32 }) }];
        var part = done > 0 ? clip({ x: shape.x, y: shape.y, width: shape.width * done, height: shape.height }) : null;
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
            var value = [lane.get(it.person), it.start, it.end];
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
        var it = p.data.item;
        var head = esc(it.person) + (labelCol ? ' · ' + esc(nameOf(it.row[labelCol])) : '');
        var span = esc(when.format(new Date(it.start))) + (it.end > it.start ? ' – ' + esc(when.format(new Date(it.end))) : '');
        var done = it.done === undefined || it.done === null ? '' : '<br>' + esc(ctx.t('timeline.done', { pct: ctx.format(it.done, 'ratio') }));
        var late = it.late ? '<br>⚠︎ ' + esc(ctx.t('timeline.lateOne')) : '';
        return '<strong>' + head + '</strong><br>' + span + (statusCol ? '<br>' + esc(nameOf(it.row[statusCol])) : '') + done + late;
      };
      chart.setOption(option);
      itemsOnHover(ctx, chart, function (p) {
        var it = p.data.item;
        return it ? { label: it.person + (labelCol ? ' · ' + nameOf(it.row[labelCol]) : ''), column: labelCol || personCol, row: it.row } : null;
      });
      var title = ctx.attr('title');
      var min = Math.min.apply(null, items.map(function (it) { return it.start; }));
      var max = Math.max.apply(null, items.map(function (it) { return it.end; }));
      said(chart, ctx.t('chart.timeline') + (title ? ': ' + title : '') + '. ' + ctx.t('timeline.aria', {
        n: ctx.format(items.length, 'int'),
        people: ctx.format(people.length, 'int'),
        from: when.format(new Date(min)),
        to: when.format(new Date(max)),
      }) + '.');
      // What is late, in words with its sign: the outline on the bar is only colour.
      var lateOnes = items.filter(function (it) { return it.late; });
      if (lateOnes.length) {
        var lateNames = lateOnes.slice(0, 5).map(function (it) { return labelCol ? nameOf(it.row[labelCol]) : it.person; });
        ctx.el.appendChild(make('p', 'pt-timeline-late', '⚠︎ ' + ctx.t('timeline.late', { n: ctx.format(lateOnes.length, 'int'), list: lateNames.join(', ') })));
      }
      if (people.length < peopleAll.length) note(ctx, ctx.t('timeline.limited', { n: ctx.format(people.length, 'int'), total: ctx.format(peopleAll.length, 'int') }));
      truncatedNote(ctx, table);
      return function () { chart.dispose(); };
    },
  });

  // ---- pt-profile ------------------------------------------------------------

  var PROFILE_LIMIT = 12;
  var profileIds = 0;

  /** Up to two initials of a name, for the round mark of a profile. */
  function initialsOf(name) {
    var words = String(name).trim().split(/\s+/).filter(Boolean);
    var first = words[0] ? Array.from(words[0])[0] : '';
    var second = words.length > 1 ? Array.from(words[words.length - 1])[0] : '';
    return (first + second).toUpperCase() || '·';
  }

  define('pt-profile', {
    render: function (ctx) {
      var table = ctx.data();
      var nameCol = ctx.attr('name');
      var subCol = ctx.attr('subtitle');
      var fields = ctx.list('fields');
      var headers = ctx.list('headers');
      var known = columnSet(table);
      var formats = Object.create(null);
      // As in tables, a format for a column the data does not have formats nothing.
      pairs(ctx.list('formats')).forEach(function (p) {
        checkFormat(ctx, known, 'formats', p[1]);
        formats[p[0]] = p[1];
      });
      addTitle(ctx);
      if (!table.rows.length) return empty(ctx);
      var limit = ctx.number('limit', PROFILE_LIMIT);
      var shown = table.rows.slice(0, limit);
      var grid = document.createElement('div');
      grid.className = 'pt-profiles';
      shown.forEach(function (r) {
        var name = nameOf(r[nameCol]);
        var card = document.createElement('article');
        card.className = 'pt-profile';
        var head = document.createElement('div');
        head.className = 'pt-profile-head';
        var mark = document.createElement('span');
        mark.className = 'pt-avatar';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = initialsOf(name);
        var who = document.createElement('div');
        who.className = 'pt-profile-who';
        // The name is the card's heading: people move from one card to the next by headings, and the card is named by it.
        var title = document.createElement('div');
        title.className = 'pt-profile-name';
        title.setAttribute('role', 'heading');
        title.setAttribute('aria-level', '3');
        title.id = 'pt-profile-' + ++profileIds;
        title.textContent = name;
        card.setAttribute('aria-labelledby', title.id);
        who.appendChild(title);
        if (subCol && r[subCol] !== null && r[subCol] !== undefined && r[subCol] !== '') {
          var sub = document.createElement('div');
          sub.className = 'pt-profile-sub';
          sub.textContent = String(r[subCol]);
          who.appendChild(sub);
        }
        head.appendChild(mark);
        head.appendChild(who);
        card.appendChild(head);
        if (fields.length) {
          var list = document.createElement('dl');
          list.className = 'pt-profile-fields';
          fields.forEach(function (col, i) {
            var item = document.createElement('div');
            var dt = document.createElement('dt');
            dt.textContent = headers[i] || col;
            var dd = document.createElement('dd');
            dd.textContent = ctx.format(r[col], formats[col], r);
            if (ctx.kind(col) === 'number' || formats[col]) dd.className = 'num';
            if (ctx.mark) ctx.mark(dd, { label: name + ' · ' + (headers[i] || col), column: col, row: r });
            item.appendChild(dt);
            item.appendChild(dd);
            list.appendChild(item);
          });
          card.appendChild(list);
        }
        if (ctx.mark) ctx.mark(card, { label: name, row: r });
        grid.appendChild(card);
      });
      ctx.el.appendChild(grid);
      if (table.rows.length > shown.length) note(ctx, ctx.t('profile.limited', { n: ctx.format(shown.length, 'int'), total: ctx.format(table.rows.length, 'int') }));
      truncatedNote(ctx, table);
    },
  });

  // ---- shared by the lists below ---------------------------------------------

  /** An element with its class and, when given, its text. */
  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /** Text only screen readers get. */
  function spoken(text) {
    return make('span', 'pt-sr-only', text);
  }

  /**
   * Puts parts in an element with a space between them: the layout draws the gap, and the space keeps
   * them apart for whoever copies the text or hears it read.
   */
  function join(parent, parts) {
    parts.forEach(function (part) {
      if (!part) return;
      if (parent.childNodes.length) parent.appendChild(document.createTextNode(' '));
      parent.appendChild(part);
    });
    return parent;
  }

  /** A whole number an attribute gives, held between two ends. */
  function between(ctx, name, fallback, min, max) {
    return Math.max(min, Math.min(Math.round(ctx.number(name, fallback)), max));
  }

  /** "Showing {n} of {total}." under a list that leaves rows out. */
  function leftOut(ctx, shown, total) {
    if (total > shown) note(ctx, ctx.t('profile.limited', { n: ctx.format(shown, 'int'), total: ctx.format(total, 'int') }));
  }

  // ---- pt-leaderboard --------------------------------------------------------

  /** Rows a ranking shows unless the page says, and at most once it is opened. */
  var LEADER_LIMIT = 10;
  var LEADER_CAP = 100;

  define('pt-leaderboard', {
    render: function (ctx) {
      var table = ctx.data();
      var nameCol = ctx.attr('name');
      var valueCol = ctx.attr('value');
      // subtitle="instance, site, verdict": a few words beside the name, from one or more columns.
      var subCols = ctx.list('subtitle');
      var compareCol = ctx.attr('compare');
      var better = ctx.attr('better') || 'none';
      var sort = ctx.attr('sort') || 'desc';
      var known = columnSet(table);
      // fields: more figures of each row, under its bar, with their labels and formats.
      var fields = ctx.list('fields');
      var fieldHeaders = ctx.list('headers');
      var fieldFormats = Object.create(null);
      pairs(ctx.list('formats')).forEach(function (p) {
        checkFormat(ctx, known, 'formats', p[1]);
        fieldFormats[p[0]] = p[1];
      });
      // drill: a click on a name opens the page's detail list, its inputs taken from the row (drill-row).
      var drillName = ctx.attr('drill');
      var drillRow = pairs(ctx.list('drill-row'));
      drillRow.forEach(function (p) { checkColumn(ctx, known, 'drill-row', p[1]); });
      var open = clickOf(ctx, known);
      /** The name as a way in: to its detail list, or to the filters it sets. */
      var wayIn = function (el, it) {
        if (drillName) {
          drillable(ctx, el, function () {
            var inputs = {};
            drillRow.forEach(function (p) { inputs[p[0]] = it.row[p[1]]; });
            ctx.drill(drillName, inputs, it.name);
          });
        } else if (open) {
          linkable(ctx, el, function () { open(it.row); });
        }
      };
      var subtitleOf = function (r) {
        var words = subCols.map(function (c) { return nameOf(r[c]); }).filter(function (w) { return w !== '–'; });
        return words.length ? make('span', 'pt-leader-sub', words.join(' · ')) : null;
      };
      var factsOf = function (r) {
        if (!fields.length) return null;
        var facts = make('div', 'pt-leader-facts');
        fields.forEach(function (col, k) {
          join(facts, [join(make('span', 'pt-leader-fact'), [make('span', 'pt-leader-fact-label', fieldHeaders[k] || col), make('span', 'pt-leader-fact-value', ctx.format(r[col], fieldFormats[col], r))])]);
        });
        return facts;
      };
      addTitle(ctx);
      var items = [];
      table.rows.forEach(function (r) {
        var v = ctx.toNumber(r[valueCol]);
        if (v !== null) items.push({ row: r, name: nameOf(r[nameCol]), value: v, previous: compareCol ? ctx.toNumber(r[compareCol]) : null });
      });
      if (!items.length) return empty(ctx);
      // Amounts in several currencies cannot be ranked against each other.
      var format = fixFormat(ctx, ctx.attr('format'), table.rows);
      if (format === null) return mixedCurrencies(ctx);
      var order = function (key) {
        return function (a, b) { return sort === 'asc' ? a[key] - b[key] : b[key] - a[key]; };
      };
      if (sort !== 'none') items.sort(order('value'));
      // With rank-change, where each stood by the value it had before: how many places it moved since.
      var places = ctx.bool('rank-change', false) && Boolean(compareCol) && sort !== 'none';
      if (places) {
        items
          .filter(function (it) { return it.previous !== null; })
          .sort(order('previous'))
          .forEach(function (it, i) { it.was = i + 1; });
      }
      var total = items.reduce(function (sum, it) { return sum + it.value; }, 0);
      // A share of the total only means something when no value takes from it.
      var shares = ctx.bool('share', false) && total > 0 && items.every(function (it) { return it.value >= 0; });
      var top = items.reduce(function (m, it) { return Math.max(m, Math.abs(it.value)); }, 0);
      // Whether moving up the list is good news: it is when the list starts with the best.
      var upIsGood = better === 'none' ? null : (better === 'up') === (sort === 'desc');

      /** How many places an item moved: an arrow and a number, and the same in words for screen readers. */
      var moved = function (it, now) {
        var span = make('span', 'pt-delta flat');
        if (it.was === undefined) {
          span.textContent = ctx.t('leader.new');
          return span;
        }
        var n = it.was - now;
        var tone = n && upIsGood !== null ? ((n > 0) === upIsGood ? 'good' : 'bad') : 'flat';
        span.className = 'pt-delta ' + tone;
        span.textContent = (n > 0 ? '▲ ' + n : n < 0 ? '▼ ' + -n : '–') + (tone === 'good' ? ' ✓' : tone === 'bad' ? ' ⚠︎' : '');
        var words = n > 0 ? ctx.t('leader.up', { n: n }) : n < 0 ? ctx.t('leader.down', { n: -n }) : ctx.t('leader.same');
        span.setAttribute('role', 'img');
        span.setAttribute('aria-label', words);
        span.title = words;
        return span;
      };

      var row = function (it, i) {
        var li = make('li', 'pt-leader-row');
        // The list numbers its items for screen readers already.
        var rank = make('span', 'pt-leader-rank', ctx.format(i + 1, 'int'));
        rank.setAttribute('aria-hidden', 'true');
        var main = make('div', 'pt-leader-main');
        var line = make('div', 'pt-leader-line');
        var who = make('span', 'pt-leader-who');
        var name = make('span', 'pt-leader-name', it.name);
        join(who, [name, subtitleOf(it.row)]);
        wayIn(name, it);
        var figures = make('span', 'pt-leader-figures');
        join(figures, [
          places ? moved(it, i + 1) : compareCol ? delta(ctx, it.value, it.previous, better, format, [it.row], undefined, ctx.attr('change')) : null,
          make('span', 'pt-leader-value', ctx.format(it.value, format, it.row)),
          shares ? make('span', 'pt-leader-share', ctx.format(it.value / total, 'ratio')) : null,
        ]);
        join(line, [who, figures]);
        // The bar is the value against the first of the list: the number beside it says the same.
        var track = make('div', 'pt-leader-track' + (it.value < 0 ? ' neg' : ''));
        track.setAttribute('aria-hidden', 'true');
        var bar = make('span');
        bar.style.width = (top > 0 ? (Math.abs(it.value) / top) * 100 : 0) + '%';
        track.appendChild(bar);
        main.appendChild(line);
        main.appendChild(track);
        var facts = factsOf(it.row);
        if (facts) main.appendChild(facts);
        join(li, [rank, main]);
        if (ctx.mark) ctx.mark(li, { label: it.name, column: valueCol, row: it.row });
        return li;
      };

      // shape="podium": the first three on steps as tall as their values (second, first, third), the rest listed under them.
      var podium = ctx.attr('shape') === 'podium' && sort !== 'none' && items.length >= 3 && items.slice(0, 3).every(function (it) { return it.value > 0; });
      var offset = podium ? 3 : 0;
      if (podium) {
        var steps = make('ol', 'pt-podium');
        items.slice(0, 3).forEach(function (it, i) {
          var step = make('li', 'pt-podium-place is-' + (i + 1));
          var block = make('span', 'pt-podium-step', ctx.format(i + 1, 'int'));
          block.setAttribute('aria-hidden', 'true');
          // The steps keep a floor, so the third is a step even when it is far behind.
          block.style.height = Math.round(36 + (Math.abs(it.value) / top) * 64) + 'px';
          var name = make('span', 'pt-podium-name', it.name);
          wayIn(name, it);
          join(step, [
            name,
            subtitleOf(it.row),
            make('span', 'pt-podium-value', ctx.format(it.value, format, it.row)),
            shares ? make('span', 'pt-leader-share', ctx.format(it.value / total, 'ratio')) : null,
            block,
          ]);
          if (ctx.mark) ctx.mark(step, { label: it.name, column: valueCol, row: it.row });
          steps.appendChild(step);
        });
        ctx.el.appendChild(steps);
      }
      var list = make('ol', 'pt-leader');
      // The list goes on from the podium's places, for screen readers too.
      if (offset) list.start = offset + 1;
      var draw = function (n) {
        list.textContent = '';
        items.slice(offset, n).forEach(function (it, i) { list.appendChild(row(it, i + offset)); });
      };
      var first = Math.min(items.length, between(ctx, 'limit', LEADER_LIMIT, 1, LEADER_CAP));
      var all = Math.min(items.length, LEADER_CAP);
      draw(first);
      if (list.childNodes.length || all > first) ctx.el.appendChild(list);
      if (all > first) {
        // The rest of the list is one click away, and back.
        var more = make('button', 'pt-link');
        more.type = 'button';
        var opened = false;
        var label = function () {
          more.textContent = opened ? ctx.t('leader.less') : ctx.t('leader.all', { n: ctx.format(all, 'int') });
          more.setAttribute('aria-expanded', String(opened));
        };
        more.addEventListener('click', function () {
          opened = !opened;
          draw(opened ? all : first);
          label();
        });
        label();
        var foot = make('div', 'pt-leader-more');
        foot.appendChild(more);
        ctx.el.appendChild(foot);
      }
      leftOut(ctx, all, items.length);
      truncatedNote(ctx, table, shares);
    },
  });

  // ---- pt-breakdown ----------------------------------------------------------

  /** Parts a whole is split in unless the page says: more than a few and the smallest cannot be told apart. */
  var BREAKDOWN_LIMIT = 6;

  /** Whole numbers that add up to `total`, each as near its share as it can be (the largest remainders first). */
  function wholeShares(values, total) {
    var sum = values.reduce(function (a, b) { return a + b; }, 0);
    var exact = values.map(function (v) { return sum > 0 ? (v / sum) * total : 0; });
    var whole = exact.map(Math.floor);
    var left = total - whole.reduce(function (a, b) { return a + b; }, 0);
    exact
      .map(function (e, i) { return { i: i, rest: e - whole[i] }; })
      .sort(function (a, b) { return b.rest - a.rest || a.i - b.i; })
      .slice(0, left)
      .forEach(function (e) { whole[e.i]++; });
    return whole;
  }

  /** A ring split in arcs, one per part, starting at the top. */
  function ringOf(parts, total, colors) {
    var svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 120 120');
    svg.setAttribute('class', 'pt-breakdown-ring');
    svg.setAttribute('aria-hidden', 'true');
    var r = 50;
    var around = 2 * Math.PI * r;
    // A sliver of the ground between two arcs tells them apart without a line.
    var gap = parts.length > 1 ? 1.5 : 0;
    var at = 0;
    parts.forEach(function (p, i) {
      var length = (p.value / total) * around;
      var drawn = Math.max(0.5, length - gap);
      var arc = document.createElementNS(SVG, 'circle');
      arc.setAttribute('cx', '60');
      arc.setAttribute('cy', '60');
      arc.setAttribute('r', String(r));
      arc.setAttribute('fill', 'none');
      arc.setAttribute('stroke-width', '16');
      arc.setAttribute('style', 'stroke: ' + colors[i]);
      arc.setAttribute('stroke-dasharray', drawn.toFixed(2) + ' ' + (around - drawn).toFixed(2));
      arc.setAttribute('stroke-dashoffset', (-at).toFixed(2));
      arc.setAttribute('transform', 'rotate(-90 60 60)');
      svg.appendChild(arc);
      at += length;
    });
    return svg;
  }

  define('pt-breakdown', {
    render: function (ctx) {
      var table = ctx.data();
      var groupCol = ctx.attr('group');
      var valueCol = ctx.attr('value');
      var shape = ctx.attr('shape') || 'bar';
      addTitle(ctx);
      // Rows of the same part are added up.
      var index = new Map();
      var parts = [];
      table.rows.forEach(function (r) {
        var v = ctx.toNumber(r[valueCol]);
        if (v === null) return;
        var key = nameOf(r[groupCol]);
        var part = index.get(key);
        if (!part) {
          part = { name: key, value: 0, rows: [] };
          index.set(key, part);
          parts.push(part);
        }
        part.value += v;
        part.rows.push(r);
      });
      if (!parts.length) return empty(ctx);
      var format = fixFormat(ctx, ctx.attr('format'), table.rows);
      if (format === null) return mixedCurrencies(ctx);
      // A part below zero takes from the whole instead of being a piece of it.
      if (parts.some(function (p) { return p.value < 0; })) fail(ctx, 'breakdown.negative', { column: valueCol });
      parts = parts.filter(function (p) { return p.value > 0; });
      var total = parts.reduce(function (sum, p) { return sum + p.value; }, 0);
      if (!(total > 0)) return empty(ctx);
      if ((ctx.attr('sort') || 'desc') === 'desc') parts.sort(function (a, b) { return b.value - a.value; });
      parts = keepLargest(ctx, parts, between(ctx, 'limit', BREAKDOWN_LIMIT, 2, 8));
      var palette = seriesColors(ctx, parts.length, false);
      // What is left over is not one more category: it is drawn in grey.
      var colors = parts.map(function (p, i) { return p.other ? 'var(--neutral)' : palette[i]; });
      var shareOfTotal = function (p) { return ctx.format(p.value / total, 'ratio'); };
      var totalText = ctx.format(total, format, table.rows);
      var label = ctx.attr('total-label') || ctx.t('breakdown.total');

      var wrap = make('div', 'pt-breakdown is-' + (shape === 'donut' || shape === 'waffle' ? shape : 'bar'));
      var head = make('div', 'pt-breakdown-total');
      join(head, [make('span', 'pt-breakdown-figure', totalText), make('span', 'pt-breakdown-label', label)]);
      var title = ctx.attr('title');
      var drawing = make('div', 'pt-breakdown-drawing');
      // The drawing is one image; the list beside it has every number.
      drawing.setAttribute('role', 'img');
      drawing.setAttribute('aria-label', ctx.t('chart.breakdown') + (title ? ': ' + title : '') + '. ' + ctx.t('chart.largest', {
        n: parts.length,
        list: parts.slice(0, 3).map(function (p) { return p.name + ' ' + shareOfTotal(p); }).join(', '),
      }) + '.');
      var tip = function (p) { return p.name + ': ' + ctx.format(p.value, format, p.rows || table.rows) + ' · ' + shareOfTotal(p); };
      if (shape === 'donut') {
        drawing.classList.add('pt-breakdown-donut');
        drawing.appendChild(ringOf(parts, total, colors));
        // The total in the middle of the ring, short when it is long ($1.2M): the full figure is in its title.
        var center = make('div', 'pt-breakdown-center');
        var figure = make('span', 'pt-breakdown-figure', totalText.length > 9 && ctx.compact ? ctx.compact(total, format, table.rows) : totalText);
        figure.title = totalText;
        join(center, [figure, make('span', 'pt-breakdown-label', label)]);
        drawing.appendChild(center);
      } else if (shape === 'waffle') {
        drawing.classList.add('pt-breakdown-waffle');
        // A hundred squares, each 1 % of the whole.
        wholeShares(parts.map(function (p) { return p.value; }), 100).forEach(function (n, i) {
          for (var k = 0; k < n; k++) {
            var cell = make('span');
            cell.setAttribute('style', 'background: ' + colors[i]);
            cell.title = tip(parts[i]);
            drawing.appendChild(cell);
          }
        });
      } else {
        drawing.classList.add('pt-breakdown-bar');
        parts.forEach(function (p, i) {
          var segment = make('span');
          segment.setAttribute('style', 'flex: ' + (p.value / total).toFixed(5) + ' 1 0%; background: ' + colors[i]);
          segment.title = tip(p);
          drawing.appendChild(segment);
        });
      }

      var legend = make('ul', 'pt-breakdown-legend');
      parts.forEach(function (p, i) {
        var li = make('li', 'pt-breakdown-part');
        var key = make('span', 'pt-breakdown-key');
        key.setAttribute('aria-hidden', 'true');
        key.setAttribute('style', 'background: ' + colors[i]);
        join(li, [
          key,
          make('span', 'pt-breakdown-name', p.name),
          make('span', 'pt-breakdown-value', ctx.format(p.value, format, p.rows || table.rows)),
          make('span', 'pt-breakdown-share', shareOfTotal(p)),
        ]);
        if (ctx.mark && !p.other) ctx.mark(li, { label: p.name, column: valueCol, row: p.rows[0] });
        legend.appendChild(li);
      });

      if (shape === 'donut') {
        wrap.appendChild(drawing);
        wrap.appendChild(legend);
      } else if (shape === 'waffle') {
        var side = make('div', 'pt-breakdown-side');
        side.appendChild(head);
        side.appendChild(legend);
        wrap.appendChild(drawing);
        wrap.appendChild(side);
      } else {
        wrap.appendChild(head);
        wrap.appendChild(drawing);
        wrap.appendChild(legend);
      }
      ctx.el.appendChild(wrap);
      truncatedNote(ctx, table, true);
    },
  });

  // ---- pt-dumbbell -----------------------------------------------------------

  var DUMBBELL_LIMIT = 12;

  define('pt-dumbbell', {
    render: function (ctx) {
      var table = ctx.data();
      var nameCol = ctx.attr('name');
      var fromCol = ctx.attr('from');
      var toCol = ctx.attr('to');
      var better = ctx.attr('better') || 'none';
      var fromLabel = ctx.attr('from-label') || ctx.t('dumbbell.from');
      var toLabel = ctx.attr('to-label') || ctx.t('dumbbell.to');
      addTitle(ctx);
      var items = [];
      table.rows.forEach(function (r) {
        var a = ctx.toNumber(r[fromCol]);
        var b = ctx.toNumber(r[toCol]);
        if (a !== null || b !== null) items.push({ row: r, name: nameOf(r[nameCol]), from: a, to: b });
      });
      if (!items.length) return empty(ctx);
      // Amounts in several currencies have no scale in common.
      var format = fixFormat(ctx, ctx.attr('format'), table.rows);
      if (format === null) return mixedCurrencies(ctx);
      // Largest first; rows without the value go last.
      var largestFirst = function (key) {
        return function (a, b) {
          var x = key(a);
          var y = key(b);
          return x === y ? 0 : x === null ? 1 : y === null ? -1 : y - x;
        };
      };
      var sort = ctx.attr('sort') || 'none';
      if (sort === 'change') items.sort(largestFirst(function (it) { return it.from === null || it.to === null ? null : it.to - it.from; }));
      else if (sort === 'value') items.sort(largestFirst(function (it) { return it.to; }));
      var shown = items.slice(0, between(ctx, 'limit', DUMBBELL_LIMIT, 1, 40));
      var min = Infinity;
      var max = -Infinity;
      shown.forEach(function (it) {
        [it.from, it.to].forEach(function (v) {
          if (v === null) return;
          if (v < min) min = v;
          if (v > max) max = v;
        });
      });
      // Every row on one scale, from the smallest value shown to the largest.
      var at = function (v) { return (max > min ? (v - min) / (max - min) : 0.5) * 100; };
      var show = function (v, r) { return v === null ? '–' : ctx.format(v, format, r); };

      var wrap = make('div', 'pt-dumbbell');
      // What the two dots are, said once above the rows.
      var key = make('div', 'pt-dumbbell-key');
      key.setAttribute('aria-hidden', 'true');
      [['from', fromLabel], ['to', toLabel]].forEach(function (k) {
        var item = make('span');
        item.appendChild(make('i', 'pt-dumbbell-dot is-' + k[0]));
        item.appendChild(document.createTextNode(k[1]));
        join(key, [item]);
      });
      wrap.appendChild(key);

      var list = make('ul', 'pt-dumbbell-rows');
      shown.forEach(function (it) {
        var li = make('li', 'pt-dumbbell-row');
        li.appendChild(make('span', 'pt-dumbbell-name', it.name));
        var both = it.from !== null && it.to !== null;
        var change = both ? delta(ctx, it.to, it.from, better, format, [it.row], fromLabel, ctx.attr('change')) : null;
        // A row that got worse is drawn in grey, and its change carries the warning sign.
        if (change && change.classList.contains('bad')) li.classList.add('is-worse');
        var track = make('span', 'pt-dumbbell-track');
        track.setAttribute('aria-hidden', 'true');
        if (both) {
          var line = make('i', 'pt-dumbbell-line');
          line.style.left = Math.min(at(it.from), at(it.to)) + '%';
          line.style.width = Math.abs(at(it.to) - at(it.from)) + '%';
          track.appendChild(line);
        }
        [['from', it.from], ['to', it.to]].forEach(function (k) {
          if (k[1] === null) return;
          var dot = make('i', 'pt-dumbbell-dot is-' + k[0]);
          dot.style.left = at(k[1]) + '%';
          track.appendChild(dot);
        });
        li.appendChild(track);
        // Both values in numbers: the dots only place them.
        var figures = make('span', 'pt-dumbbell-figures');
        var before = make('span', 'pt-dumbbell-from');
        before.appendChild(spoken(fromLabel + ' '));
        before.appendChild(document.createTextNode(show(it.from, it.row)));
        var arrow = make('span', 'pt-dumbbell-arrow', '→');
        arrow.setAttribute('aria-hidden', 'true');
        var after = make('span', 'pt-dumbbell-to');
        after.appendChild(spoken(', ' + toLabel + ' '));
        after.appendChild(document.createTextNode(show(it.to, it.row)));
        join(figures, [before, arrow, after, change]);
        join(li, [figures]);
        if (ctx.mark) ctx.mark(li, { label: it.name, column: toCol, row: it.row });
        list.appendChild(li);
      });
      // The two ends of the scale, under the dots: a last row of the same grid, which is not an item.
      var axis = make('li', 'pt-dumbbell-axis');
      axis.setAttribute('aria-hidden', 'true');
      var ends = make('span');
      join(ends, [make('span', '', ctx.format(min, format, table.rows)), make('span', '', ctx.format(max, format, table.rows))]);
      axis.appendChild(ends);
      list.appendChild(axis);
      wrap.appendChild(list);
      ctx.el.appendChild(wrap);
      leftOut(ctx, shown.length, items.length);
      truncatedNote(ctx, table);
    },
  });

  // ---- pt-waterfall ----------------------------------------------------------

  var WATERFALL_LIMIT = 30;

  define('pt-waterfall', {
    render: function (ctx) {
      var table = ctx.data();
      var xCol = ctx.attr('x');
      var valueCol = ctx.attr('value');
      var opening = ctx.bool('opening', false);
      var downIsGood = ctx.attr('better') === 'down';
      addTitle(ctx);
      var all = table.rows.filter(function (r) { return ctx.toNumber(r[valueCol]) !== null; });
      if (!all.length) return empty(ctx);
      // Amounts in several currencies do not add up to a total.
      var format = fixFormat(ctx, ctx.attr('format'), table.rows);
      if (format === null) return mixedCurrencies(ctx);
      var rows = all.slice(0, WATERFALL_LIMIT);
      var names = categoryLabels(ctx, xCol, rows);
      var steps = [];
      var running = 0;
      rows.forEach(function (r, i) {
        var v = ctx.toNumber(r[valueCol]);
        // With opening, the first row is the total everything starts from; every other row moves it.
        var first = opening && i === 0;
        var to = first ? v : running + v;
        steps.push({ row: r, name: names[i], value: v, from: first ? 0 : running, to: to, total: first });
        running = to;
      });
      // The closing total is worked out here, from the steps above it.
      steps.push({ row: null, name: ctx.attr('end-label') || ctx.t('waterfall.total'), value: running, from: 0, to: running, total: true });
      var lo = 0;
      var hi = 0;
      steps.forEach(function (s) {
        lo = Math.min(lo, s.from, s.to);
        hi = Math.max(hi, s.from, s.to);
      });
      var at = function (v) { return (hi > lo ? (v - lo) / (hi - lo) : 0) * 100; };
      var list = make('ol', 'pt-waterfall');
      steps.forEach(function (s, i) {
        var li = make('li', 'pt-waterfall-row' + (s.total ? ' is-total' : ''));
        li.appendChild(make('span', 'pt-waterfall-name', s.name));
        var track = make('span', 'pt-waterfall-track');
        track.setAttribute('aria-hidden', 'true');
        if (lo < 0) {
          var zero = make('i', 'pt-waterfall-zero');
          zero.style.left = at(0) + '%';
          track.appendChild(zero);
        }
        var bar = make('i', 'pt-waterfall-bar');
        // A step up is good news unless the page says less is better (costs); its sign says which way it went.
        if (!s.total && s.value !== 0) bar.classList.add(s.value > 0 !== downIsGood ? 'is-good' : 'is-bad');
        bar.style.left = at(Math.min(s.from, s.to)) + '%';
        bar.style.width = Math.abs(at(s.to) - at(s.from)) + '%';
        track.appendChild(bar);
        // A line from where this step ends to where the next one starts.
        if (i < steps.length - 1) {
          var link = make('i', 'pt-waterfall-link');
          link.style.left = at(s.to) + '%';
          track.appendChild(link);
        }
        li.appendChild(track);
        var figure = s.total ? ctx.format(s.value, format, table.rows) : (s.value > 0 ? '+' : '') + ctx.format(s.value, format, s.row);
        join(li, [make('span', 'pt-waterfall-value', figure)]);
        if (!s.total) {
          var sofar = ctx.t('waterfall.running', { total: ctx.format(s.to, format, table.rows) });
          li.appendChild(spoken(', ' + sofar));
          li.title = sofar;
        }
        if (ctx.mark && s.row) ctx.mark(li, { label: s.name, column: valueCol, row: s.row });
        list.appendChild(li);
      });
      ctx.el.appendChild(list);
      if (all.length > rows.length) note(ctx, ctx.t('loop.capped', { n: ctx.format(rows.length, 'int'), total: ctx.format(all.length, 'int') }));
      truncatedNote(ctx, table, true);
    },
  });

  // ---- statuses and their tones ------------------------------------------------

  var TONES = ['good', 'warn', 'bad'];

  /**
   * tones="Paid:good, Late:warn, Failed:bad": which statuses read as good news, as a warning or as bad
   * news; the rest are neutral. A tone that is none of the three is said, with an example.
   */
  function tonesOf(ctx) {
    var tones = new Map();
    ctx.list('tones').forEach(function (item) {
      var i = item.lastIndexOf(':');
      var tone = i > 0 ? item.slice(i + 1).trim() : '';
      if (TONES.indexOf(tone) < 0) fail(ctx, 'attr.pair', { attribute: 'tones', item: item, example: 'Paid:good, Late:warn, Failed:bad' });
      tones.set(item.slice(0, i).trim(), tone);
    });
    return tones;
  }

  /** A status as a tag in its tone; the style sheet gives a warning or bad one its sign. */
  function statusTag(text, tone) {
    return make('span', 'chip ' + (tone || 'pt-plain'), text);
  }

  // ---- pt-feed ---------------------------------------------------------------

  var FEED_LIMIT = 10;

  define('pt-feed', {
    render: function (ctx) {
      var table = ctx.data();
      var textCol = ctx.attr('text');
      var timeCol = ctx.attr('time');
      var detailCol = ctx.attr('detail');
      var whoCol = ctx.attr('who');
      var statusCol = ctx.attr('status');
      var valueCol = ctx.attr('value');
      var format = ctx.attr('format');
      var tones = tonesOf(ctx);
      addTitle(ctx);
      if (!table.rows.length) return empty(ctx);
      var timeKind = timeCol ? ctx.kind(timeCol) : 'text';
      var dated = timeKind === 'date' || timeKind === 'datetime';
      var items = table.rows.map(function (r, i) {
        var d = dated ? parseDate(r[timeCol]) : null;
        return { row: r, at: d ? d.getTime() : null, i: i };
      });
      var sort = ctx.attr('sort') || 'desc';
      if (dated && sort !== 'none') {
        items.sort(function (a, b) {
          // Rows without a time go last, as they came.
          if (a.at === null || b.at === null) return a.at === null ? (b.at === null ? a.i - b.i : 1) : -1;
          return (sort === 'asc' ? a.at - b.at : b.at - a.at) || a.i - b.i;
        });
      }
      var shown = items.slice(0, between(ctx, 'limit', FEED_LIMIT, 1, 50));
      // Days are named with their year only when the list covers more than one.
      var years = new Set();
      shown.forEach(function (it) { if (it.at !== null) years.add(new Date(it.at).getUTCFullYear()); });
      /** @type {Intl.DateTimeFormatOptions} */
      var dayOptions = { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' };
      if (years.size > 1) dayOptions.year = 'numeric';
      var dayFormat = new Intl.DateTimeFormat(ctx.locale, dayOptions);
      var hourFormat = new Intl.DateTimeFormat(ctx.locale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
      var wrap = make('div', 'pt-feed');
      var list = null;
      var lastDay = null;
      shown.forEach(function (it) {
        var r = it.row;
        var day = it.at === null ? '–' : dayFormat.format(new Date(it.at));
        if (!list || (dated && day !== lastDay)) {
          // Each day is a heading, so the list can be crossed day by day.
          if (dated) {
            var heading = make('div', 'pt-feed-day', day);
            heading.setAttribute('role', 'heading');
            heading.setAttribute('aria-level', '4');
            wrap.appendChild(heading);
          }
          list = make('ul', 'pt-feed-list');
          wrap.appendChild(list);
          lastDay = day;
        }
        var status = statusCol ? nameOf(r[statusCol]) : '–';
        var tone = tones.get(status) || '';
        var li = make('li', 'pt-feed-item' + (tone ? ' is-' + tone : ''));
        var mark = make('span', 'pt-feed-mark');
        mark.setAttribute('aria-hidden', 'true');
        var what = nameOf(r[textCol]);
        var line = join(make('div', 'pt-feed-line'), [
          make('span', 'pt-feed-text', what),
          valueCol ? make('span', 'pt-feed-value', ctx.format(r[valueCol], format, r)) : null,
        ]);
        var detail = detailCol && nameOf(r[detailCol]) !== '–' ? make('div', 'pt-feed-detail', String(r[detailCol])) : null;
        // When (the hour, under its day; or the text as it comes), who, and its status.
        var when = null;
        if (dated) {
          if (it.at !== null && timeKind === 'datetime') when = make('time', '', hourFormat.format(new Date(it.at)));
        } else if (timeCol && nameOf(r[timeCol]) !== '–') {
          when = make('span', '', String(r[timeCol]));
        }
        var meta = join(make('div', 'pt-feed-meta'), [
          when,
          whoCol && nameOf(r[whoCol]) !== '–' ? make('span', '', String(r[whoCol])) : null,
          status !== '–' ? statusTag(status, tone) : null,
        ]);
        var body = join(make('div', 'pt-feed-body'), [line, detail, meta.childNodes.length ? meta : null]);
        join(li, [mark, body]);
        if (ctx.mark) ctx.mark(li, { label: what, column: valueCol || textCol, row: r });
        list.appendChild(li);
      });
      ctx.el.appendChild(wrap);
      leftOut(ctx, shown.length, items.length);
      truncatedNote(ctx, table);
    },
  });

  // ---- pt-status -------------------------------------------------------------

  var STATUS_DAYS = 30;
  var STATUS_LIMIT = 12;

  define('pt-status', {
    render: function (ctx) {
      var table = ctx.data();
      var nameCol = ctx.attr('name');
      var dateCol = ctx.attr('date');
      var statusCol = ctx.attr('status');
      var tones = tonesOf(ctx);
      addTitle(ctx);
      // One status per item and day: the last row of a day is the one that counts.
      var byName = new Map();
      var names = [];
      var last = -Infinity;
      table.rows.forEach(function (r) {
        var d = parseDate(r[dateCol]);
        if (!d) return;
        var day = Math.floor(d.getTime() / DAY_MS);
        var name = nameOf(r[nameCol]);
        var days = byName.get(name);
        if (!days) {
          days = new Map();
          byName.set(name, days);
          names.push(name);
        }
        days.set(day, { status: nameOf(r[statusCol]), row: r });
        if (day > last) last = day;
      });
      if (!names.length) return empty(ctx);
      // The days up to the latest one in the data, whether or not each has a row.
      var span = between(ctx, 'days', STATUS_DAYS, 7, 90);
      var first = last - span + 1;
      var shown = names.slice(0, between(ctx, 'limit', STATUS_LIMIT, 1, 40));
      var dayFormat = new Intl.DateTimeFormat(ctx.locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
      var dayText = function (day) { return dayFormat.format(new Date(day * DAY_MS)); };
      var goodOnes = [];
      tones.forEach(function (tone, status) { if (tone === 'good') goodOnes.push(status); });
      var seen = new Set();
      var list = make('ul', 'pt-status');
      shown.forEach(function (name) {
        var days = byName.get(name);
        // Its status now is the one of its latest day.
        var latest = null;
        days.forEach(function (v, day) { if (!latest || day > latest.day) latest = { day: day, status: v.status, row: v.row }; });
        var strip = make('span', 'pt-status-strip');
        var counts = new Map();
        var withData = 0;
        var good = 0;
        for (var day = first; day <= last; day++) {
          var v = days.get(day);
          var cell = make('i', v ? 'is-' + (tones.get(v.status) || 'plain') : 'is-none');
          cell.title = dayText(day) + ': ' + (v ? v.status : ctx.t('status.none'));
          strip.appendChild(cell);
          if (!v) continue;
          counts.set(v.status, (counts.get(v.status) || 0) + 1);
          seen.add(v.status);
          withData++;
          if (tones.get(v.status) === 'good') good++;
        }
        // The strip is one image: how many days of each status, the most frequent first.
        var summary = Array.from(counts)
          .sort(function (a, b) { return b[1] - a[1]; })
          .map(function (e) { return ctx.format(e[1], 'int') + ' ' + e[0]; })
          .join(', ');
        strip.setAttribute('role', 'img');
        strip.setAttribute('aria-label', ctx.t('status.strip', { n: span, from: dayText(first), to: dayText(last), list: summary || ctx.t('status.none') }));
        // The share of its days with data that went well, when the page says which statuses are good.
        var share = null;
        if (goodOnes.length && withData) {
          share = make('span', 'pt-status-share', ctx.format(good / withData, 'ratio'));
          share.title = ctx.t('status.share', { statuses: goodOnes.join(', ') });
          share.appendChild(spoken(' ' + share.title));
        }
        var li = join(make('li', 'pt-status-row'), [make('span', 'pt-status-name', name), statusTag(latest.status, tones.get(latest.status)), strip, share]);
        if (ctx.mark) ctx.mark(li, { label: name, column: statusCol, row: latest.row });
        list.appendChild(li);
      });
      ctx.el.appendChild(list);
      // What each height and colour of the strip is: the statuses of the page in its order, then the others.
      var named = Array.from(tones.keys()).filter(function (s) { return seen.has(s); });
      seen.forEach(function (s) { if (!tones.has(s)) named.push(s); });
      var key = make('div', 'pt-status-key');
      key.setAttribute('aria-hidden', 'true');
      named.forEach(function (s) {
        var item = make('span');
        item.appendChild(make('i', 'is-' + (tones.get(s) || 'plain')));
        item.appendChild(document.createTextNode(s));
        join(key, [item]);
      });
      if (named.length) ctx.el.appendChild(key);
      leftOut(ctx, shown.length, names.length);
      truncatedNote(ctx, table);
    },
  });

  // ---- pt-cohort -------------------------------------------------------------

  /** Cohorts (the latest) and periods (the first) a cohort table shows at most. */
  var COHORT_ROWS = 36;
  var COHORT_PERIODS = 24;

  define('pt-cohort', {
    render: function (ctx) {
      var table = ctx.data();
      var cohortCol = ctx.attr('cohort');
      var periodCol = ctx.attr('period');
      var valueCol = ctx.attr('value');
      var asShare = ctx.attr('show') !== 'value';
      var titleEl = addTitle(ctx);
      if (!table.rows.length) return empty(ctx);
      var format = fixFormat(ctx, ctx.attr('format'), table.rows);
      if (format === null) return mixedCurrencies(ctx);
      // Cohorts and periods in their order: dates and numbers sorted, other names as they come.
      var byCohort = inOrder(ctx, cohortCol, table.rows);
      var cohortNames = categoryLabels(ctx, cohortCol, byCohort);
      var index = new Map();
      var cohorts = [];
      byCohort.forEach(function (r, i) {
        var key = nameOf(r[cohortCol]);
        var cohort = index.get(key);
        if (!cohort) {
          cohort = { label: cohortNames[i], cells: new Map() };
          index.set(key, cohort);
          cohorts.push(cohort);
        }
        var period = nameOf(r[periodCol]);
        var cell = cohort.cells.get(period);
        if (!cell) {
          cell = { value: 0, rows: [], any: false };
          cohort.cells.set(period, cell);
        }
        var v = ctx.toNumber(r[valueCol]);
        if (v !== null) {
          cell.value += v;
          cell.any = true;
        }
        cell.rows.push(r);
      });
      var byPeriod = inOrder(ctx, periodCol, table.rows);
      var periodNames = categoryLabels(ctx, periodCol, byPeriod);
      var periods = [];
      var known = new Set();
      byPeriod.forEach(function (r, i) {
        var key = nameOf(r[periodCol]);
        if (known.has(key)) return;
        known.add(key);
        periods.push({ key: key, label: periodNames[i] });
      });
      var allCohorts = cohorts.length;
      var allPeriods = periods.length;
      cohorts = cohorts.slice(-COHORT_ROWS);
      periods = periods.slice(0, COHORT_PERIODS);
      // A cohort's size is what it had in its first period with data: every later cell is a share of it.
      cohorts.forEach(function (cohort) {
        cohort.start = null;
        cohort.base = null;
        periods.some(function (period) {
          var c = cohort.cells.get(period.key);
          if (!c || !c.any) return false;
          cohort.start = period.key;
          cohort.base = c.value;
          return true;
        });
      });
      var valueAt = function (cohort, period) {
        var cell = cohort.cells.get(period.key);
        if (!cell || !cell.any) return null;
        if (!asShare) return cell.value;
        return cohort.base > 0 ? cell.value / cohort.base : null;
      };
      // Shades: a share of the cohort from none to all of it; plain values from the smallest to the largest.
      var low = asShare ? 0 : Infinity;
      var high = asShare ? 1 : -Infinity;
      if (!asShare) {
        cohorts.forEach(function (cohort) {
          periods.forEach(function (period) {
            var v = valueAt(cohort, period);
            if (v === null) return;
            if (v < low) low = v;
            if (v > high) high = v;
          });
        });
      }
      var accent = ctx.theme.color.accent;
      var shade = function (td, v) {
        var share = high > low ? Math.max(0, Math.min((v - low) / (high - low), 1)) : 0.5;
        td.style.backgroundColor = tint(accent, 0.05 + share * 0.4);
      };
      var show = function (v, rows) { return asShare ? ctx.format(v, 'ratio') : ctx.format(v, format, rows); };

      var wrap = make('div', 'pt-table pt-pivot pt-cohort');
      var tableEl = document.createElement('table');
      if (titleEl) tableEl.setAttribute('aria-labelledby', titleEl.id);
      var cell = function (tag, text, cls, scope) {
        var c = make(tag, cls, text);
        if (scope) c.setAttribute('scope', scope);
        return c;
      };
      var head = document.createElement('tr');
      head.appendChild(cell('th', ctx.attr('cohort-label') || cohortCol, '', 'col'));
      if (asShare) head.appendChild(cell('th', ctx.t('cohort.size'), 'num', 'col'));
      var word = ctx.attr('period-label');
      periods.forEach(function (period) { head.appendChild(cell('th', (word ? word + ' ' : '') + period.label, 'num', 'col')); });
      var thead = document.createElement('thead');
      thead.appendChild(head);
      tableEl.appendChild(thead);
      var tbody = document.createElement('tbody');
      cohorts.forEach(function (cohort) {
        var tr = document.createElement('tr');
        tr.appendChild(cell('th', cohort.label, '', 'row'));
        if (asShare) tr.appendChild(cell('td', cohort.base === null ? '' : ctx.format(cohort.base, format, table.rows), 'num'));
        periods.forEach(function (period) {
          var v = valueAt(cohort, period);
          var td = cell('td', v === null ? '' : show(v, cohort.cells.get(period.key).rows), 'num');
          // The period a cohort starts in is all of it by definition: it is written, not shaded.
          if (asShare && period.key === cohort.start) td.classList.add('pt-cohort-start');
          if (v !== null) {
            if (!td.classList.contains('pt-cohort-start')) shade(td, v);
            if (ctx.mark) ctx.mark(td, { label: cohort.label + ' · ' + (word ? word + ' ' : '') + period.label, column: valueCol, row: cohort.cells.get(period.key).rows[0] });
          }
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      tableEl.appendChild(tbody);
      if (ctx.bool('average', true) && cohorts.length > 1) {
        // Shares are averaged by the size of each cohort, over the cohorts that reached that period.
        var foot = document.createElement('tr');
        foot.appendChild(cell('th', ctx.t('cohort.average'), '', 'row'));
        if (asShare) foot.appendChild(cell('td', '', 'num'));
        periods.forEach(function (period) {
          var sum = 0;
          var over = 0;
          cohorts.forEach(function (cohort) {
            var c = cohort.cells.get(period.key);
            if (!c || !c.any || (asShare && !(cohort.base > 0))) return;
            sum += c.value;
            over += asShare ? cohort.base : 1;
          });
          var td = cell('td', over > 0 ? show(sum / over, table.rows) : '', 'num');
          if (over > 0 && !(asShare && sum === over)) shade(td, sum / over);
          foot.appendChild(td);
        });
        var tfoot = document.createElement('tfoot');
        tfoot.appendChild(foot);
        tableEl.appendChild(tfoot);
      }
      var scroll = scrollable(ctx, tableEl, titleEl);
      capHeight(ctx, scroll.frame);
      wrap.appendChild(scroll.frame);
      ctx.el.appendChild(wrap);
      scroll.update();
      if (allCohorts > cohorts.length) note(ctx, ctx.t('cohort.limited', { n: ctx.format(cohorts.length, 'int'), total: ctx.format(allCohorts, 'int') }));
      if (allPeriods > periods.length) note(ctx, ctx.t('cohort.periodsLimited', { n: ctx.format(periods.length, 'int'), total: ctx.format(allPeriods, 'int') }));
      truncatedNote(ctx, table, true);
    },
  });

  // ---- pt-boxplot ------------------------------------------------------------

  var BOX_LIMIT = 12;
  /** Dots drawn per row for values far from the rest. */
  var BOX_OUTLIERS = 24;

  /** The value a share of the way through sorted values: between two of them, in proportion. */
  function quantile(sorted, q) {
    var at = (sorted.length - 1) * q;
    var lo = Math.floor(at);
    var hi = Math.ceil(at);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
  }

  define('pt-boxplot', {
    render: function (ctx) {
      var table = ctx.data();
      var valueCol = ctx.attr('value');
      var groupCol = ctx.attr('group');
      addTitle(ctx);
      var index = new Map();
      var groups = [];
      table.rows.forEach(function (r) {
        var v = ctx.toNumber(r[valueCol]);
        if (v === null) return;
        var key = groupCol ? nameOf(r[groupCol]) : '';
        var group = index.get(key);
        if (!group) {
          group = { name: key, values: [], row: r };
          index.set(key, group);
          groups.push(group);
        }
        group.values.push(v);
      });
      if (!groups.length) return empty(ctx);
      // Amounts in several currencies have no scale in common.
      var format = fixFormat(ctx, ctx.attr('format'), table.rows);
      if (format === null) return mixedCurrencies(ctx);
      groups.forEach(function (g) {
        var s = g.values.sort(function (a, b) { return a - b; });
        g.q1 = quantile(s, 0.25);
        g.median = quantile(s, 0.5);
        g.q3 = quantile(s, 0.75);
        // The whiskers reach the last values within a box and a half of the box; what lies beyond is far from the rest.
        var reach = (g.q3 - g.q1) * 1.5;
        g.low = s.filter(function (v) { return v >= g.q1 - reach; })[0];
        g.high = s.filter(function (v) { return v <= g.q3 + reach; }).pop();
        g.far = s.filter(function (v) { return v < g.low || v > g.high; });
        g.min = s[0];
        g.max = s[s.length - 1];
      });
      if (ctx.attr('sort') === 'median') groups.sort(function (a, b) { return b.median - a.median; });
      var shown = groups.slice(0, between(ctx, 'limit', BOX_LIMIT, 1, 30));
      var min = Math.min.apply(null, shown.map(function (g) { return g.min; }));
      var max = Math.max.apply(null, shown.map(function (g) { return g.max; }));
      var at = function (v) { return (max > min ? (v - min) / (max - min) : 0.5) * 100; };
      var show = function (v) { return ctx.format(v, format, table.rows); };
      var placed = function (cls, from, to) {
        var part = make('i', cls);
        part.style.left = at(from) + '%';
        if (to !== undefined) part.style.width = at(to) - at(from) + '%';
        return part;
      };
      var list = make('ul', 'pt-box' + (groupCol ? '' : ' is-single'));
      shown.forEach(function (g) {
        var track = make('span', 'pt-box-track');
        track.setAttribute('aria-hidden', 'true');
        track.appendChild(placed('pt-box-whisker', g.low, g.high));
        track.appendChild(placed('pt-box-box', g.q1, g.q3));
        track.appendChild(placed('pt-box-median', g.median));
        g.far.slice(0, BOX_OUTLIERS).forEach(function (v) { track.appendChild(placed('pt-box-far', v)); });
        // The median in numbers, and how many rows it is the middle of.
        var figures = join(make('span', 'pt-box-figures'), [
          make('span', 'pt-box-value', show(g.median)),
          make('span', 'pt-box-count', ctx.t('box.median') + ' · ' + ctx.t('histogram.rows', { n: ctx.format(g.values.length, 'int') })),
        ]);
        // The rest of the drawing in words: where the values go, and where half of them are.
        var words = ctx.t('box.aria', { low: show(g.min), high: show(g.max), q1: show(g.q1), q3: show(g.q3) });
        if (g.far.length) words += '; ' + ctx.t('box.far', { n: g.far.length });
        var li = join(make('li', 'pt-box-row'), [groupCol ? make('span', 'pt-box-name', g.name) : null, track, figures, spoken(', ' + words)]);
        li.title = words;
        if (ctx.mark) ctx.mark(li, { label: g.name || ctx.attr('title') || valueCol, column: valueCol, row: g.row });
        list.appendChild(li);
      });
      // The two ends of the scale, under the boxes: a last row of the same grid, which is not an item.
      var axis = make('li', 'pt-box-axis');
      axis.setAttribute('aria-hidden', 'true');
      axis.appendChild(join(make('span'), [make('span', '', show(min)), make('span', '', show(max))]));
      list.appendChild(axis);
      ctx.el.appendChild(list);
      // Not everyone has read a box plot before: one line says how.
      note(ctx, ctx.t('box.key'));
      leftOut(ctx, shown.length, groups.length);
      truncatedNote(ctx, table, true);
    },
  });

  // ---- pt-pace ---------------------------------------------------------------

  /** The first and last day (in days since 1970) of the month, quarter or year a day falls in. */
  function periodOf(day, period) {
    var d = new Date(day * DAY_MS);
    var m = d.getUTCMonth();
    var from = period === 'year' ? 0 : period === 'quarter' ? m - (m % 3) : m;
    var months = period === 'year' ? 12 : period === 'quarter' ? 3 : 1;
    return [Date.UTC(d.getUTCFullYear(), from, 1) / DAY_MS, Date.UTC(d.getUTCFullYear(), from + months, 1) / DAY_MS - 1];
  }

  /** A day given in an attribute (2026-12-31), in days since 1970, or null. */
  function dayAttr(ctx, name) {
    var d = parseDate(ctx.attr(name) || '');
    return d ? Math.floor(d.getTime() / DAY_MS) : null;
  }

  define('pt-pace', {
    render: function (ctx) {
      var table = ctx.data();
      var xCol = ctx.attr('x');
      var valueCol = ctx.attr('value');
      var goalCol = ctx.attr('goal');
      var limit = ctx.attr('better') === 'down';
      addTitle(ctx);
      // Each day's total.
      var byDay = new Map();
      table.rows.forEach(function (r) {
        var d = parseDate(r[xCol]);
        var v = ctx.toNumber(r[valueCol]);
        if (!d || v === null) return;
        var day = Math.floor(d.getTime() / DAY_MS);
        byDay.set(day, (byDay.get(day) || 0) + v);
      });
      if (!byDay.size) return empty(ctx);
      var format = fixFormat(ctx, ctx.attr('format'), table.rows);
      if (format === null) return mixedCurrencies(ctx);
      var target = goalCol ? ctx.toNumber(table.rows[0][goalCol]) : ctx.number('target', NaN);
      if (!(target > 0)) fail(ctx, 'progress.noGoal');
      // The period is the one the latest day falls in, unless the page names its first and last day.
      var latest = Math.max.apply(null, Array.from(byDay.keys()));
      var range = periodOf(latest, ctx.attr('period') || 'month');
      var start = dayAttr(ctx, 'start');
      var end = dayAttr(ctx, 'end');
      if (start === null) start = range[0];
      if (end === null) end = range[1];
      if (end < start) fail(ctx, 'pace.range');
      var outside = 0;
      byDay.forEach(function (_, day) { if (day < start || day > end) outside++; });
      var through = Math.min(latest, end);
      if (through < start) return empty(ctx);
      // days="weekdays" (Monday to Friday) or "mon-sat": the pace counts only those days, and holidays leave
      // days out too; what sells on a day left out still adds to the total. The chart keeps every day.
      var daysMode = ctx.attr('days') || 'all';
      var holidays = new Set(ctx.list('holidays').map(function (h) {
        var d = parseDate(h);
        if (!d) fail(ctx, 'pace.holiday', { value: h });
        return Math.floor(d.getTime() / DAY_MS);
      }));
      var onCountedWeekday = function (d) {
        var weekday = new Date(d * DAY_MS).getUTCDay();
        return daysMode === 'weekdays' ? weekday >= 1 && weekday <= 5 : daysMode === 'mon-sat' ? weekday >= 1 : true;
      };
      var counts = function (d) { return !holidays.has(d) && onCountedWeekday(d); };
      var countBetween = function (a, b) {
        var n = 0;
        for (var d = a; d <= b; d++) if (counts(d)) n++;
        return n;
      };
      // Days of the calendar, to draw; days that count, to work out the pace.
      var spanDays = end - start + 1;
      var pastDays = through - start + 1;
      var total = countBetween(start, end);
      var elapsed = countBetween(start, through);
      var remaining = countBetween(through + 1, end);
      // The running total, day by day, and the day it first reached the target.
      var running = [];
      var actual = 0;
      var reachedOn = null;
      for (var day = start; day <= through; day++) {
        actual += byDay.get(day) || 0;
        running.push(actual);
        if (reachedOn === null && actual >= target) reachedOn = day;
      }
      var rate = elapsed > 0 ? actual / elapsed : 0;
      var projected = actual + rate * remaining;
      // At this rate, the day the running total gets to the target (when it has not yet), adding only on days that count.
      var crossing = null;
      if (reachedOn === null && rate > 0) {
        var sum = actual;
        for (var next = through + 1; next <= through + 3660; next++) {
          if (counts(next)) sum += rate;
          if (sum >= target) {
            crossing = next;
            break;
          }
        }
      }
      var working = daysMode === 'weekdays' || daysMode === 'mon-sat';
      var dayFormat = new Intl.DateTimeFormat(ctx.locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
      var dayText = function (d) { return dayFormat.format(new Date(d * DAY_MS)); };
      var show = function (v) { return ctx.format(v, format, table.rows); };
      var good = limit ? projected <= target : projected >= target;
      var targetName = ctx.attr('target-label') || ctx.t(limit ? 'chart.limit' : 'chart.target');

      // Three figures: so far, where it is heading, and the target.
      var figures = make('div', 'pt-pace-figures');
      var figure = function (label, value, note, tone) {
        var box = make('div', 'pt-pace-figure');
        var number = make('span', 'pt-pace-value' + (tone ? ' ' + tone : ''), value);
        return join(box, [make('span', 'pt-pace-label', label), number, note ? make('span', 'pt-pace-note', note) : null]);
      };
      join(figures, [
        figure(ctx.t('pace.sofar'), show(actual), ctx.t('pace.through', { date: dayText(through) })),
        figure(ctx.t('pace.projected'), show(projected), ctx.t('pace.atEnd', { date: dayText(end) }), good ? 'good' : 'bad'),
        figure(targetName, show(target)),
      ]);
      ctx.el.appendChild(figures);
      // Where that leaves it, in a sentence; the sign says it as well as the colour.
      var sentence = [];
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
      var says = make('p', 'pt-pace-says ' + (good ? 'good' : 'bad'), (good ? '✓ ' : '⚠︎ ') + sentence.join(' '));
      ctx.el.appendChild(says);
      // Which days the pace counts, when not all of them.
      // Only the holidays that take a day from this period: in it, and on a day that would count. A list
      // for the whole year names only this month's.
      var holidaysIn = 0;
      holidays.forEach(function (d) { if (d >= start && d <= end && onCountedWeekday(d)) holidaysIn++; });
      if (working || holidaysIn) {
        var counted = [working ? ctx.t(daysMode === 'weekdays' ? 'pace.weekdays' : 'pace.monSat') : '', holidaysIn ? ctx.t('pace.holidaysOut', { n: holidaysIn }) : ''];
        ctx.el.appendChild(make('p', 'pt-pace-days', counted.filter(Boolean).join(' ')));
      }

      var chart = startChart(ctx, 220);
      if (!chart) return;
      var c = ctx.theme.color;
      var labels = [];
      var soFar = [];
      var ahead = [];
      var even = [];
      for (var i = 0; i < spanDays; i++) {
        labels.push(dayText(start + i));
        soFar.push(i < pastDays ? running[i] : null);
        // The projection starts where the running total is now, and grows on the days that count.
        ahead.push(i < pastDays - 1 ? null : actual + rate * countBetween(through + 1, start + i));
        even.push(total > 0 ? (target * countBetween(start, start + i)) / total : null);
      }
      var accent = ctx.theme.single || ctx.theme.series[0];
      var option = baseOption(ctx);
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
      var line = function (name, data, style) {
        return Object.assign({ name: chartText(name), type: 'line', data: data, showSymbol: false, emphasis: { disabled: true } }, style);
      };
      var named = { sofar: ctx.t('pace.sofar'), projected: ctx.t('pace.projected'), even: ctx.t('pace.even') };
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
      var host = chart.getDom();
      host.setAttribute('aria-label', host.getAttribute('aria-label') + ' ' + says.textContent.replace(/^\S+ /, ''));
      pointsOnHover(ctx, chart, 'x', function (k) {
        return k < pastDays ? { label: labels[k], column: valueCol } : null;
      });
      if (outside) note(ctx, ctx.t('pace.outside', { n: ctx.format(outside, 'int'), from: dayText(start), to: dayText(end) }));
      truncatedNote(ctx, table, true);
      return function () { chart.dispose(); };
    },
  });

  // ---- pt-board --------------------------------------------------------------

  /** Cards a column shows at most, and columns a board draws at most. */
  var BOARD_CARDS = 8;
  var BOARD_STAGES = 12;

  define('pt-board', {
    render: function (ctx) {
      var table = ctx.data();
      var stageCol = ctx.attr('stage');
      var nameCol = ctx.attr('name');
      var subCol = ctx.attr('subtitle');
      var valueCol = ctx.attr('value');
      var whoCol = ctx.attr('who');
      var statusCol = ctx.attr('status');
      var ageCol = ctx.attr('age');
      var stuck = ctx.number('stuck', NaN);
      var tones = tonesOf(ctx);
      var open = clickOf(ctx, columnSet(table));
      var titleEl = addTitle(ctx);
      if (!table.rows.length) return empty(ctx);
      var format = fixFormat(ctx, ctx.attr('format'), table.rows);
      if (format === null) return mixedCurrencies(ctx);
      // The stages the page names, in its order and even when empty; then the others, as they come.
      var index = new Map();
      var stages = [];
      var stage = function (name) {
        var s = index.get(name);
        if (!s) {
          s = { name: name, rows: [], total: 0 };
          index.set(name, s);
          stages.push(s);
        }
        return s;
      };
      ctx.list('stages').forEach(stage);
      table.rows.forEach(function (r) {
        var s = stage(nameOf(r[stageCol]));
        s.rows.push(r);
        if (valueCol) s.total += ctx.toNumber(r[valueCol]) || 0;
      });
      var sort = ctx.attr('sort') || 'none';
      var key = sort === 'value' ? valueCol : sort === 'age' ? ageCol : null;
      if (key) {
        stages.forEach(function (s) {
          s.rows = s.rows.slice().sort(function (a, b) { return (ctx.toNumber(b[key]) || 0) - (ctx.toNumber(a[key]) || 0); });
        });
      }
      var perStage = between(ctx, 'limit', BOARD_CARDS, 1, 50);
      var shown = stages.slice(0, BOARD_STAGES);
      var board = make('div', 'pt-board');
      shown.forEach(function (s) {
        var column = make('section', 'pt-board-col');
        var head = make('div', 'pt-board-head');
        var name = make('span', 'pt-board-stage', s.name);
        name.id = 'pt-board-' + ++lastId;
        column.setAttribute('aria-labelledby', name.id);
        var count = make('span', 'pt-board-count', ctx.format(s.rows.length, 'int'));
        count.setAttribute('aria-label', ctx.t('board.items', { n: s.rows.length }));
        join(head, [name, count, valueCol ? make('span', 'pt-board-total', ctx.format(s.total, format, s.rows)) : null]);
        column.appendChild(head);
        var list = make('ul', 'pt-board-cards');
        s.rows.slice(0, perStage).forEach(function (r) {
          var card = make('li', 'pt-board-card');
          var title = make('span', 'pt-board-name', nameOf(r[nameCol]));
          if (open) linkable(ctx, title, function () { open(r); });
          var top = join(make('div', 'pt-board-top'), [title, valueCol ? make('span', 'pt-board-value', ctx.format(r[valueCol], format, r)) : null]);
          var sub = subCol && nameOf(r[subCol]) !== '–' ? make('div', 'pt-board-sub', String(r[subCol])) : null;
          // Who has it, its status, and how long it has waited: past stuck days, a warning with its sign.
          var age = ageCol ? ctx.toNumber(r[ageCol]) : null;
          var waited = null;
          if (age !== null) {
            var late = age >= stuck;
            waited = make('span', late ? 'chip warn' : 'pt-board-age', ctx.t('board.days', { n: Math.round(age) }));
          }
          var status = statusCol && nameOf(r[statusCol]) !== '–' ? statusTag(String(r[statusCol]), tones.get(String(r[statusCol]))) : null;
          var meta = join(make('div', 'pt-board-meta'), [whoCol && nameOf(r[whoCol]) !== '–' ? make('span', '', String(r[whoCol])) : null, status, waited]);
          join(card, [top, sub, meta.childNodes.length ? meta : null]);
          if (age !== null && age >= stuck) card.classList.add('is-stuck');
          if (ctx.mark) ctx.mark(card, { label: nameOf(r[nameCol]), column: valueCol || stageCol, row: r });
          list.appendChild(card);
        });
        column.appendChild(list);
        if (!s.rows.length) column.appendChild(make('div', 'pt-board-none', '–'));
        if (s.rows.length > perStage) column.appendChild(make('div', 'pt-board-more', ctx.t('board.more', { n: ctx.format(s.rows.length - perStage, 'int') })));
        board.appendChild(column);
      });
      board.style.setProperty('--pt-board-cols', String(shown.length));
      var scroll = scrollable(ctx, board, titleEl);
      ctx.el.appendChild(scroll.frame);
      scroll.update();
      if (stages.length > shown.length) note(ctx, ctx.t('board.stagesLimited', { n: ctx.format(shown.length, 'int'), total: ctx.format(stages.length, 'int') }));
      truncatedNote(ctx, table, Boolean(valueCol));
    },
  });

  // ---- pt-metric-list --------------------------------------------------------

  var METRIC_LIMIT = 20;

  /** "Revenue:money0, Margin:ratio": what each named thing gets, by its name; checked with `check`. */
  function byName(ctx, attribute, check) {
    var out = new Map();
    ctx.list(attribute).forEach(function (item) {
      var i = item.lastIndexOf(':');
      if (i <= 0) fail(ctx, 'attr.pair', { attribute: attribute, item: item, example: check.example });
      var value = item.slice(i + 1).trim();
      check(value, item);
      out.set(item.slice(0, i).trim(), value);
    });
    return out;
  }

  define('pt-metric-list', {
    render: function (ctx) {
      var table = ctx.data();
      var metricCol = ctx.attr('metric');
      var xCol = ctx.attr('x');
      var valueCol = ctx.attr('value');
      var prevCol = ctx.attr('previous');
      var agg = ctx.attr('aggregate') || (xCol ? 'last' : 'sum');
      var formatCheck = function (format) { if (!ctx.isFormat(format)) fail(ctx, 'attr.format', { attribute: 'formats', format: format }); };
      formatCheck.example = 'Revenue:money0, Margin:ratio';
      var betterCheck = function (better, item) { if (['up', 'down', 'none'].indexOf(better) < 0) fail(ctx, 'attr.pair', { attribute: 'better', item: item, example: betterCheck.example }); };
      betterCheck.example = 'Revenue:up, Cost:down';
      var formats = byName(ctx, 'formats', formatCheck);
      var betters = byName(ctx, 'better', betterCheck);
      addTitle(ctx);
      // Each metric's rows, in the order the page names them (only those), or as they come.
      var index = new Map();
      var metrics = [];
      var named = ctx.list('metrics');
      named.forEach(function (name) {
        index.set(name, { name: name, rows: [] });
        metrics.push(index.get(name));
      });
      table.rows.forEach(function (r) {
        var name = nameOf(r[metricCol]);
        var m = index.get(name);
        if (!m) {
          if (named.length) return;
          m = { name: name, rows: [] };
          index.set(name, m);
          metrics.push(m);
        }
        m.rows.push(r);
      });
      metrics = metrics.filter(function (m) { return m.rows.length; });
      if (!metrics.length) return empty(ctx);
      var shown = metrics.slice(0, METRIC_LIMIT);
      var color = ctx.theme.single || ctx.theme.series[0];
      var drawings = [];
      var list = make('ul', 'pt-metrics');
      shown.forEach(function (m) {
        var rows = xCol ? inOrder(ctx, xCol, m.rows) : m.rows;
        var format = fixFormat(ctx, formats.get(m.name), rows);
        var value = ctx.aggregate(rows.map(function (r) { return r[valueCol]; }), agg);
        var covered = agg === 'first' ? rows.slice(0, 1) : agg === 'last' ? rows.slice(-1) : rows;
        var figure = make('span', 'pt-metric-value', format === null ? ctx.t('money.mixed') : ctx.format(value, format, covered));
        // The trend of its points, in the order of x.
        var points = [];
        if (xCol) {
          rows.forEach(function (r, i) {
            var v = ctx.toNumber(r[valueCol]);
            if (v !== null) points.push({ i: i, v: v, row: r });
          });
        }
        var spark = make('span', 'pt-metric-spark');
        if (points.length >= 2 && format !== null) {
          var svg = document.createElementNS(SVG, 'svg');
          svg.setAttribute('height', '28');
          svg.setAttribute('preserveAspectRatio', 'none');
          svg.setAttribute('role', 'img');
          svg.setAttribute('aria-label', ctx.t('spark.aria', {
            label: m.name,
            n: ctx.format(points.length, 'int'),
            first: ctx.format(points[0].v, format, [points[0].row]),
            last: ctx.format(points[points.length - 1].v, format, [points[points.length - 1].row]),
          }));
          spark.appendChild(svg);
          drawings.push({ svg: svg, points: points, slots: rows.length });
        }
        // Its change: against the previous period's column, or since its first point.
        var change = null;
        if (format !== null) {
          var better = betters.get(m.name) || 'none';
          if (prevCol) {
            change = delta(ctx, value, ctx.aggregate(rows.map(function (r) { return r[prevCol]; }), agg), better, format, covered, undefined, ctx.attr('change'));
          } else if (points.length >= 2) {
            var first = points[0];
            var dateLabel = dateLabels(ctx, xCol, rows.map(function (r) { return r[xCol]; }));
            var since = ctx.t('spark.since', { from: dateLabel ? dateLabel(first.row[xCol]) : nameOf(first.row[xCol]) });
            change = delta(ctx, points[points.length - 1].v, first.v, better, format, [points[points.length - 1].row], since, ctx.attr('change'));
          }
        }
        var li = join(make('li', 'pt-metric'), [make('span', 'pt-metric-name', m.name), spark, figure, change || make('span', 'pt-delta flat')]);
        if (ctx.mark) ctx.mark(li, { label: m.name, column: valueCol, row: covered[covered.length - 1] });
        list.appendChild(li);
      });
      ctx.el.appendChild(list);
      // Each line drawn at its real width, so it keeps its thickness; again when the block changes width.
      var draw = function () {
        drawings.forEach(function (d) {
          var width = Math.max(40, Math.round(d.svg.getBoundingClientRect().width || 100));
          drawSpark(d.svg, d.points, d.slots, width, 28, color, false);
        });
      };
      draw();
      ctx.onResize(draw);
      leftOut(ctx, shown.length, metrics.length);
      truncatedNote(ctx, table, agg !== 'first' && agg !== 'last');
    },
  });

  // ---- pt-diverging ----------------------------------------------------------

  var DIVERGING_LIMIT = 12;

  define('pt-diverging', {
    render: function (ctx) {
      var table = ctx.data();
      var nameCol = ctx.attr('name');
      var valueCol = ctx.attr('value');
      var downIsGood = ctx.attr('better') === 'down';
      addTitle(ctx);
      var items = [];
      table.rows.forEach(function (r) {
        var v = ctx.toNumber(r[valueCol]);
        if (v !== null) items.push({ row: r, name: nameOf(r[nameCol]), value: v });
      });
      if (!items.length) return empty(ctx);
      var format = fixFormat(ctx, ctx.attr('format'), table.rows);
      if (format === null) return mixedCurrencies(ctx);
      var signed = function (v, rows) { return (v > 0 ? '+' : '') + ctx.format(v, format, rows); };
      var net = items.reduce(function (sum, it) { return sum + it.value; }, 0);
      // The largest changes either way, from the largest gain down to the largest drop.
      var shown = items
        .slice()
        .sort(function (a, b) { return Math.abs(b.value) - Math.abs(a.value); })
        .slice(0, between(ctx, 'limit', DIVERGING_LIMIT, 2, 40));
      if ((ctx.attr('sort') || 'desc') === 'desc') shown.sort(function (a, b) { return b.value - a.value; });
      else shown.sort(function (a, b) { return items.indexOf(a) - items.indexOf(b); });
      var top = shown.reduce(function (m, it) { return Math.max(m, Math.abs(it.value)); }, 0);
      var gain = items.reduce(function (m, it) { return it.value > 0 && (!m || it.value > m.value) ? it : m; }, null);
      var drop = items.reduce(function (m, it) { return it.value < 0 && (!m || it.value < m.value) ? it : m; }, null);
      var head = make('div', 'pt-diverging-head');
      if (ctx.bool('net', true)) {
        join(head, [make('span', 'pt-diverging-net', signed(net, table.rows)), make('span', 'pt-diverging-label', ctx.attr('net-label') || ctx.t('diverging.net'))]);
      }
      var words = [];
      if (gain) words.push(ctx.t('diverging.gain', { name: gain.name, value: signed(gain.value, gain.row) }));
      if (drop) words.push(ctx.t('diverging.drop', { name: drop.name, value: signed(drop.value, drop.row) }));
      if (words.length) join(head, [make('p', 'pt-diverging-says', words.join(' '))]);
      if (head.childNodes.length) ctx.el.appendChild(head);
      var list = make('ul', 'pt-diverging');
      shown.forEach(function (it) {
        var good = it.value !== 0 && it.value > 0 !== downIsGood;
        var track = make('span', 'pt-diverging-track');
        track.setAttribute('aria-hidden', 'true');
        var bar = make('i', it.value === 0 ? '' : good ? 'is-good' : 'is-bad');
        var share = top > 0 ? (Math.abs(it.value) / top) * 50 : 0;
        // From the middle: to the right for a rise, to the left for a fall.
        bar.style.left = (it.value < 0 ? 50 - share : 50) + '%';
        bar.style.width = share + '%';
        track.appendChild(bar);
        var li = join(make('li', 'pt-diverging-row'), [make('span', 'pt-diverging-name', it.name), track, make('span', 'pt-diverging-value' + (it.value === 0 ? '' : good ? ' good' : ' bad'), signed(it.value, it.row))]);
        if (ctx.mark) ctx.mark(li, { label: it.name, column: valueCol, row: it.row });
        list.appendChild(li);
      });
      ctx.el.appendChild(list);
      leftOut(ctx, shown.length, items.length);
      truncatedNote(ctx, table, true);
    },
  });

  // ---- a forecast on a line chart -----------------------------------------------

  /** The z value that leaves 10 % on each side of a normal curve: 8 values in 10 fall within it. */
  var Z80 = 1.2816;

  /**
   * A straight line through a series' points (least squares), carried n points past its end, with the
   * range 8 values in 10 would fall in: wider the further it goes. Null with fewer than three points.
   */
  function forecastOf(data, n) {
    var pts = [];
    data.forEach(function (v, i) { if (v !== null && v !== undefined) pts.push([i, v]); });
    if (pts.length < 3) return null;
    var k = pts.length;
    var mx = pts.reduce(function (s, p) { return s + p[0]; }, 0) / k;
    var my = pts.reduce(function (s, p) { return s + p[1]; }, 0) / k;
    var sxx = pts.reduce(function (s, p) { return s + (p[0] - mx) * (p[0] - mx); }, 0);
    var sxy = pts.reduce(function (s, p) { return s + (p[0] - mx) * (p[1] - my); }, 0);
    var b = sxy / sxx;
    var a = my - b * mx;
    var sse = pts.reduce(function (s, p) { var e = p[1] - (a + b * p[0]); return s + e * e; }, 0);
    var spread = Math.sqrt(sse / (k - 2));
    var last = data.length - 1;
    var out = { values: [], low: [], high: [], points: k, atLast: a + b * last };
    for (var j = 1; j <= n; j++) {
      var x = last + j;
      var fit = a + b * x;
      var half = Z80 * spread * Math.sqrt(1 + 1 / k + ((x - mx) * (x - mx)) / sxx);
      out.values.push(fit);
      out.low.push(fit - half);
      out.high.push(fit + half);
    }
    return out;
  }

  /** scenarios="Low:1%, Base:3%, High:6%" as [{ name, rate }]: a share of growth a point, with or without its % sign. */
  function scenariosOf(ctx) {
    return ctx.list('scenarios').map(function (item) {
      var i = item.lastIndexOf(':');
      var rate = i > 0 ? Number(item.slice(i + 1).replace('%', '').trim()) : NaN;
      if (!Number.isFinite(rate) || rate <= -100) fail(ctx, 'attr.pair', { attribute: 'scenarios', item: item, example: 'Low:1%, Base:3%, High:6%' });
      return { name: item.slice(0, i).trim(), rate: rate / 100 };
    });
  }

  /** Weeks a forecast by weekday looks back over. */
  var FORECAST_WEEKS = 4;

  /**
   * A forecast for data with a weekly rhythm (low weekends): each day ahead is the average of the same weekday
   * over the last four weeks, with the range 8 values in 10 of that weekday would fall in. One point a day only.
   */
  function weekdayForecastOf(ctx, column, keys, data, n) {
    var kind = ctx.kind(column);
    var days = keys.map(function (k) {
      var d = kind === 'date' || kind === 'datetime' ? parseDate(k) : null;
      return d ? Math.floor(d.getTime() / DAY_MS) : null;
    });
    var daily = days.length >= 7 && days.every(function (d, i) { return d !== null && (i === 0 || d - days[i - 1] === 1); });
    if (!daily) fail(ctx, 'forecast.daily');
    var last = days[days.length - 1];
    var out = { values: [], low: [], high: [], weeks: FORECAST_WEEKS, atLast: data[data.length - 1] };
    for (var j = 1; j <= n; j++) {
      var day = last + j;
      // The same weekday in the last four weeks: 7, 14, 21 and 28 days before the first day ahead of it.
      var same = [];
      for (var w = 1; w <= FORECAST_WEEKS; w++) {
        var back = day - 7 * Math.ceil(j / 7) - 7 * (w - 1);
        var at = days.indexOf(back);
        if (at >= 0 && data[at] !== null && data[at] !== undefined) same.push(data[at]);
      }
      if (!same.length) {
        out.values.push(null);
        out.low.push(null);
        out.high.push(null);
        continue;
      }
      var mean = same.reduce(function (a, b) { return a + b; }, 0) / same.length;
      var spread = same.length > 1 ? Math.sqrt(same.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / (same.length - 1)) : 0;
      var half = Z80 * spread * Math.sqrt(1 + 1 / same.length);
      out.values.push(mean);
      out.low.push(mean - half);
      out.high.push(mean + half);
    }
    return out;
  }

  /** The next n values of an x column after its last: dates a step (a month, or the last gap) apart, numbers too, or +1, +2… */
  function nextCategories(ctx, column, keys, n) {
    var kind = ctx.kind(column);
    var out = [];
    var j;
    if (kind === 'date' || kind === 'datetime') {
      var dates = keys.map(parseDate).filter(Boolean);
      if (dates.length >= 2) {
        var last = dates[dates.length - 1];
        var monthly = dates.every(function (d) { return d.getUTCDate() === 1 && !d.getUTCHours() && !d.getUTCMinutes(); });
        var step = last.getTime() - dates[dates.length - 2].getTime();
        for (j = 1; j <= n; j++) {
          var d = monthly ? new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + j, 1)) : new Date(last.getTime() + step * j);
          var iso = d.toISOString();
          out.push(kind === 'date' ? iso.slice(0, 10) : iso.slice(0, 10) + ' ' + iso.slice(11, 19));
        }
        return out;
      }
    }
    if (kind === 'number' && keys.length >= 2) {
      var a = ctx.toNumber(keys[keys.length - 2]);
      var b = ctx.toNumber(keys[keys.length - 1]);
      if (a !== null && b !== null && b !== a) {
        for (j = 1; j <= n; j++) out.push(String(b + (b - a) * j));
        return out;
      }
    }
    for (j = 1; j <= n; j++) out.push('+' + j);
    return out;
  }

  // ---- pt-abtest -------------------------------------------------------------

  /** The share of a normal curve below z (Φ), to within 1e-7 (Abramowitz and Stegun 26.2.17). */
  function normalBelow(z) {
    var t = 1 / (1 + 0.2316419 * Math.abs(z));
    var d = 0.3989422804014327 * Math.exp((-z * z) / 2);
    var tail = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z > 0 ? 1 - tail : tail;
  }

  /** The z that leaves the rest of each confidence level outside, half on each side. */
  var Z_FOR = { 90: 1.6449, 95: 1.96, 99: 2.5758 };
  /** Fewer cases than this (conversions, or the rest; or rows, for means) and the normal curve is only a rough guide. */
  var FEW_CASES = 10;
  var FEW_ROWS = 30;

  define('pt-abtest', {
    render: function (ctx) {
      var table = ctx.data();
      var variantCol = ctx.attr('variant');
      var visitorsCol = ctx.attr('visitors');
      var conversionsCol = ctx.attr('conversions');
      var meanCol = ctx.attr('mean');
      var sdCol = ctx.attr('sd');
      if (!conversionsCol && !(meanCol && sdCol)) fail(ctx, 'abtest.measure');
      var means = !conversionsCol;
      var level = Number(ctx.attr('confidence') || 95);
      var z = Z_FOR[level] || Z_FOR[95];
      if (!Z_FOR[level]) level = 95;
      var downIsGood = ctx.attr('better') === 'down';
      addTitle(ctx);
      // One group per variant. Counts of the same variant add up (rows by day); a mean cannot.
      var index = new Map();
      var groups = [];
      table.rows.forEach(function (r) {
        var n = ctx.toNumber(r[visitorsCol]);
        if (n === null) return;
        var name = nameOf(r[variantCol]);
        var g = index.get(name);
        if (g && means) fail(ctx, 'abtest.twice', { name: name });
        if (!g) {
          g = { name: name, n: 0, x: 0, rows: [] };
          index.set(name, g);
          groups.push(g);
        }
        g.n += n;
        g.rows.push(r);
        if (means) {
          g.mean = ctx.toNumber(r[meanCol]);
          g.sd = ctx.toNumber(r[sdCol]);
        } else {
          g.x += ctx.toNumber(r[conversionsCol]) || 0;
        }
      });
      groups = groups.filter(function (g) { return g.n > 0 && (!means || (g.mean !== null && g.sd !== null)); });
      if (!groups.length) return empty(ctx);
      var named = ctx.attr('control');
      var control = named ? index.get(named) : groups[0];
      if (!control || groups.indexOf(control) < 0) fail(ctx, 'abtest.noControl', { name: named });
      if (groups.length < 2) return empty(ctx, ctx.t('abtest.one'));
      var format = means ? fixFormat(ctx, ctx.attr('format'), table.rows) : 'ratio';
      if (format === null) return mixedCurrencies(ctx);
      groups.forEach(function (g) {
        if (!means && (g.x < 0 || g.x > g.n)) fail(ctx, 'abtest.counts', { name: g.name });
        if (means && g.sd < 0) fail(ctx, 'abtest.counts', { name: g.name });
        g.value = means ? g.mean : g.x / g.n;
        // The variance of its estimate: of a proportion, or of a mean from its spread.
        g.v = means ? (g.sd * g.sd) / g.n : (g.value * (1 - g.value)) / g.n;
        g.few = means ? g.n < FEW_ROWS : Math.min(g.x, g.n - g.x) < FEW_CASES;
      });
      // The change against the control as a share of it, unless the page asks for the plain difference (or the control is nothing).
      var relative = (ctx.attr('show') || 'lift') === 'lift' && control.value > 0;
      var scale = relative ? 1 / control.value : 1;
      var change = function (v) {
        var sign = v > 0 ? '+' : '';
        if (relative) return sign + ctx.format(v, 'ratio');
        if (!means) return sign + ctx.t('abtest.points', { n: ctx.format(v * 100, 'dec1') });
        return sign + ctx.format(v, format, table.rows);
      };
      var pFormat = new Intl.NumberFormat(ctx.locale, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
      var pText = function (p) { return p < 0.001 ? ctx.t('abtest.pBelow', { p: pFormat.format(0.001) }) : ctx.t('abtest.p', { p: pFormat.format(p) }); };
      // Each variant against the control: the difference, its interval, and how likely so large a one is by chance.
      // The interval and the p value come from the same spread, so they always agree.
      var tests = new Map();
      groups.forEach(function (g) {
        if (g === control) return;
        var d = g.value - control.value;
        var se = Math.sqrt(g.v + control.v);
        var low = d - z * se;
        var high = d + z * se;
        var p = se > 0 ? 2 * (1 - normalBelow(Math.abs(d) / se)) : d === 0 ? 1 : 0;
        var clear = low > 0 || high < 0;
        tests.set(g, { d: d * scale, low: low * scale, high: high * scale, p: p, clear: clear, good: clear && low > 0 !== downIsGood });
      });
      var reach = 0;
      tests.forEach(function (t) { reach = Math.max(reach, Math.abs(t.low), Math.abs(t.high)); });
      var at = function (v) { return 50 + (reach > 0 ? (v / reach) * 50 : 0); };
      var rangeOf = function (t) { return ctx.t('abtest.range', { low: change(t.low), high: change(t.high) }); };
      var list = make('ul', 'pt-abtest');
      groups.forEach(function (g) {
        var t = tests.get(g);
        var name = join(make('span', 'pt-abtest-name'), [make('span', '', g.name), g === control ? statusTag(ctx.t('abtest.control'), '') : null]);
        var counts = means
          ? ctx.t('abtest.n', { n: ctx.format(g.n, 'int') })
          : ctx.t('abtest.of', { x: ctx.format(g.x, 'int'), n: ctx.format(g.n, 'int') });
        var figures = join(make('span', 'pt-abtest-figures'), [make('span', 'pt-abtest-value', ctx.format(g.value, format, g.rows)), make('span', 'pt-abtest-counts', counts)]);
        var track = make('span', 'pt-abtest-track');
        track.setAttribute('aria-hidden', 'true');
        var lift = make('span', 'pt-abtest-lift');
        if (t) {
          var tone = !t.clear ? 'is-unclear' : t.good ? 'is-good' : 'is-bad';
          var bar = make('i', 'pt-abtest-interval ' + tone);
          bar.style.left = at(t.low) + '%';
          bar.style.width = at(t.high) - at(t.low) + '%';
          var dot = make('i', 'pt-abtest-dot ' + tone);
          dot.style.left = at(t.d) + '%';
          track.appendChild(bar);
          track.appendChild(dot);
          join(lift, [make('span', 'pt-abtest-change' + (t.clear ? (t.good ? ' good' : ' bad') : ''), change(t.d)), make('span', 'pt-abtest-range', rangeOf(t))]);
          lift.title = pText(t.p);
        } else {
          lift.appendChild(make('span', 'pt-abtest-range', '–'));
        }
        var li = join(make('li', 'pt-abtest-row' + (g === control ? ' is-control' : '')), [name, figures, track, lift]);
        if (ctx.mark) ctx.mark(li, { label: g.name, column: means ? meanCol : conversionsCol, row: g.rows[0] });
        list.appendChild(li);
      });
      // The two ends of the scale and its middle, under the intervals: a last row of the same grid, which is not an item.
      var axis = make('li', 'pt-abtest-axis');
      axis.setAttribute('aria-hidden', 'true');
      axis.appendChild(join(make('span'), [make('span', '', change(-reach)), make('span', '', change(0).replace(/^\+/, '')), make('span', '', change(reach))]));
      list.appendChild(axis);
      ctx.el.appendChild(list);
      // What it means, a sentence per variant, with its sign as well as its colour.
      var says = make('div', 'pt-abtest-says');
      tests.forEach(function (t, g) {
        var vars = { name: g.name, control: control.name, lift: change(t.d), range: rangeOf(t), level: level };
        var line = !t.clear
          ? make('p', '', '– ' + ctx.t('abtest.unclear', vars))
          : make('p', t.good ? 'good' : 'bad', (t.good ? '✓ ' : '⚠︎ ') + ctx.t(t.good ? 'abtest.better' : 'abtest.worse', vars));
        line.appendChild(make('span', 'pt-abtest-p', ' ' + pText(t.p)));
        says.appendChild(line);
      });
      ctx.el.appendChild(says);
      var few = groups.filter(function (g) { return g.few; }).map(function (g) { return g.name; });
      if (few.length) note(ctx, ctx.t('abtest.few', { list: few.join(', ') }));
      note(ctx, ctx.t('abtest.key', { level: level }));
      truncatedNote(ctx, table, true);
    },
  });

  // ---- pt-month --------------------------------------------------------------

  /** Events a day shows in the grid; the rest are counted, and listed when the day is picked. */
  var MONTH_CHIPS = 3;
  /** Days an event spanning several is shown on at most. */
  var MONTH_SPAN = 31;

  /** The first day of the week where the page's language is spoken, as getUTCDay counts: 0 Sunday … 6 Saturday. */
  function weekStartOf(locale) {
    try {
      // getWeekInfo (and weekInfo before it) is newer than the types this is checked with.
      var l = /** @type {any} */ (new Intl.Locale(locale));
      var info = typeof l.getWeekInfo === 'function' ? l.getWeekInfo() : l.weekInfo;
      if (info && info.firstDay) return info.firstDay % 7;
    } catch (e) {
      // A language the browser does not know: Monday.
    }
    return 1;
  }

  define('pt-month', {
    render: function (ctx) {
      var table = ctx.data();
      var dateCol = ctx.attr('date');
      var endCol = ctx.attr('end');
      var textCol = ctx.attr('text');
      var statusCol = ctx.attr('status');
      var tones = tonesOf(ctx);
      addTitle(ctx);
      // Each event on every day it covers.
      var withTime = ctx.kind(dateCol) === 'datetime';
      var hourFormat = new Intl.DateTimeFormat(ctx.locale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
      var byDay = new Map();
      var first = Infinity;
      var last = -Infinity;
      table.rows.forEach(function (r) {
        var s = parseDate(r[dateCol]);
        if (!s) return;
        var e = endCol ? parseDate(r[endCol]) : null;
        var from = Math.floor(s.getTime() / DAY_MS);
        var to = Math.min(e ? Math.max(from, Math.floor(e.getTime() / DAY_MS)) : from, from + MONTH_SPAN - 1);
        var status = statusCol ? nameOf(r[statusCol]) : '';
        var event = {
          row: r,
          text: nameOf(r[textCol]),
          time: withTime && (s.getUTCHours() || s.getUTCMinutes()) ? hourFormat.format(s) : '',
          status: status === '–' ? '' : status,
          tone: tones.get(status) || '',
          days: to - from + 1,
        };
        for (var day = from; day <= to; day++) {
          if (!byDay.has(day)) byDay.set(day, []);
          byDay.get(day).push(event);
        }
        first = Math.min(first, from);
        last = Math.max(last, to);
      });
      if (!byDay.size) return empty(ctx);
      var monthOf = function (day) {
        var d = new Date(day * DAY_MS);
        return d.getUTCFullYear() * 12 + d.getUTCMonth();
      };
      // The month shown: the page's (month="2026-12", or a date from a filter), or the first with events.
      var askedText = (ctx.attr('month') || '').trim();
      var asked = askedText ? parseDate(/^\d{4}-\d{2}$/.test(askedText) ? askedText + '-01' : askedText) : null;
      if (askedText && !asked) fail(ctx, 'month.month', { value: askedText });
      var shown = asked ? asked.getUTCFullYear() * 12 + asked.getUTCMonth() : monthOf(first);
      var lowest = Math.min(shown, monthOf(first));
      var highest = Math.max(shown, monthOf(last));
      var selected = null;
      var weekStart = weekStartOf(ctx.locale);
      var monthName = new Intl.DateTimeFormat(ctx.locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
      var weekdayName = new Intl.DateTimeFormat(ctx.locale, { weekday: 'short', timeZone: 'UTC' });
      var dayName = new Intl.DateTimeFormat(ctx.locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
      var capital = function (s) { return s.charAt(0).toLocaleUpperCase(ctx.locale) + s.slice(1); };
      var dayText = function (day) { return capital(dayName.format(new Date(day * DAY_MS))); };

      var wrap = make('div', 'pt-month');
      var head = make('div', 'pt-month-head');
      var button = function (label, text) {
        var b = make('button', 'pt-month-step', text);
        b.type = 'button';
        b.setAttribute('aria-label', label);
        return b;
      };
      var prev = button(ctx.t('month.previous'), '‹');
      var next = button(ctx.t('month.next'), '›');
      var name = make('span', 'pt-month-name');
      name.setAttribute('aria-live', 'polite');
      join(head, [prev, name, next]);
      var grid = make('table', 'pt-month-grid');
      var detail = make('div', 'pt-month-detail');
      wrap.appendChild(head);
      wrap.appendChild(grid);
      wrap.appendChild(detail);
      ctx.el.appendChild(wrap);

      var eventLine = function (event, tag) {
        var item = make(tag, 'pt-month-event' + (event.tone ? ' is-' + event.tone : ''));
        join(item, [event.time ? make('time', 'pt-month-time', event.time) : null, make('span', 'pt-month-text', event.text)]);
        if (ctx.mark) ctx.mark(item, { label: event.text, column: textCol, row: event.row });
        return item;
      };
      /** The events of the day picked, listed in full under the grid. */
      var showDay = function () {
        detail.textContent = '';
        var heading = make('div', 'pt-month-day-name', dayText(selected));
        heading.setAttribute('role', 'heading');
        heading.setAttribute('aria-level', '4');
        detail.appendChild(heading);
        var list = byDay.get(selected) || [];
        if (!list.length) {
          detail.appendChild(make('p', 'pt-month-none', ctx.t('month.none')));
          return;
        }
        var ul = make('ul', 'pt-month-list');
        list.forEach(function (event) {
          var li = eventLine(event, 'li');
          join(li, [event.status ? statusTag(event.status, event.tone) : null]);
          ul.appendChild(li);
        });
        detail.appendChild(ul);
      };
      var cells = new Map();
      var pick = function (day, focus) {
        if (selected !== null && cells.has(selected)) {
          cells.get(selected).tabIndex = -1;
          cells.get(selected).setAttribute('aria-pressed', 'false');
          cells.get(selected).parentElement.classList.remove('is-picked');
        }
        selected = day;
        var cell = cells.get(day);
        cell.tabIndex = 0;
        cell.setAttribute('aria-pressed', 'true');
        cell.parentElement.classList.add('is-picked');
        if (focus) cell.focus();
        showDay();
      };
      var draw = function () {
        var y = Math.floor(shown / 12);
        var m = shown % 12;
        var start = Date.UTC(y, m, 1) / DAY_MS;
        var end = Date.UTC(y, m + 1, 1) / DAY_MS - 1;
        name.textContent = capital(monthName.format(new Date(start * DAY_MS)));
        prev.disabled = shown <= lowest;
        next.disabled = shown >= highest;
        grid.textContent = '';
        cells = new Map();
        var caption = make('caption', 'pt-sr-only', name.textContent);
        grid.appendChild(caption);
        // The weekdays, from the one the week starts on where the page's language is spoken.
        var lead = (new Date(start * DAY_MS).getUTCDay() - weekStart + 7) % 7;
        var thead = make('thead');
        var headRow = make('tr');
        for (var w = 0; w < 7; w++) {
          var th = make('th', '', capital(weekdayName.format(new Date((start - lead + w) * DAY_MS))));
          th.setAttribute('scope', 'col');
          headRow.appendChild(th);
        }
        thead.appendChild(headRow);
        grid.appendChild(thead);
        var tbody = make('tbody');
        var tr = null;
        for (var day = start - lead; day <= end || (day - start + lead) % 7 !== 0; day++) {
          if ((day - start + lead) % 7 === 0) {
            tr = make('tr');
            tbody.appendChild(tr);
          }
          var td = make('td');
          tr.appendChild(td);
          // Days of the months around it fill the weeks, without their events.
          if (day < start || day > end) {
            td.className = 'is-outside';
            continue;
          }
          var events = byDay.get(day) || [];
          // The button is the day's number, named in full for screen readers; its events sit beside it in the
          // cell (the list under the grid reads them out), and a click anywhere in the cell picks the day.
          if (events.length) td.className = 'has-events';
          var cell = make('button', 'pt-month-day', String(day - start + 1));
          cell.type = 'button';
          cell.tabIndex = -1;
          cell.setAttribute('aria-pressed', 'false');
          cell.setAttribute('aria-label', dayText(day) + ': ' + (events.length ? ctx.t('month.events', { n: events.length }) : ctx.t('month.none')));
          td.appendChild(cell);
          if (events.length) {
            var chips = make('span', 'pt-month-chips');
            chips.setAttribute('aria-hidden', 'true');
            events.slice(0, MONTH_CHIPS).forEach(function (event) { chips.appendChild(eventLine(event, 'span')); });
            if (events.length > MONTH_CHIPS) chips.appendChild(make('span', 'pt-month-more', ctx.t('board.more', { n: ctx.format(events.length - MONTH_CHIPS, 'int') })));
            // Where there is no room for names, a dot per event (up to three).
            var dots = make('span', 'pt-month-dots');
            dots.setAttribute('aria-hidden', 'true');
            for (var k = 0; k < Math.min(3, events.length); k++) dots.appendChild(make('i', events[k].tone ? 'is-' + events[k].tone : ''));
            td.appendChild(chips);
            td.appendChild(dots);
          }
          (function (d) {
            td.addEventListener('click', function () { pick(d, false); });
          })(day);
          cells.set(day, cell);
        }
        grid.appendChild(tbody);
        // The day picked stays when it is in this month; else the first day with events, or the 1st.
        var keep = selected !== null && selected >= start && selected <= end ? selected : null;
        if (keep === null) {
          for (var d = start; d <= end; d++) {
            if (byDay.has(d)) {
              keep = d;
              break;
            }
          }
        }
        selected = null;
        pick(keep === null ? start : keep, false);
      };
      // Arrow keys move day by day and week by week, as in any calendar; Home and End go to the month's ends.
      grid.addEventListener('keydown', function (e) {
        var step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
        var days = Array.from(cells.keys());
        var target = step ? selected + step : e.key === 'Home' ? days[0] : e.key === 'End' ? days[days.length - 1] : null;
        if (target === null || target === undefined) return;
        e.preventDefault();
        if (cells.has(target)) pick(target, true);
      });
      prev.addEventListener('click', function () {
        if (shown <= lowest) return;
        shown--;
        draw();
      });
      next.addEventListener('click', function () {
        if (shown >= highest) return;
        shown++;
        draw();
      });
      draw();
      truncatedNote(ctx, table);
    },
  });

  // ---- reference lines, shared by the charts above ------------------------------

  /** A dashed line across a chart at a value (a goal, a budget), with its name and value at its end. */
  function targetMark(ctx, value, name, format, horizontal, position) {
    var c = ctx.theme.color;
    var at = {};
    at[horizontal ? 'xAxis' : 'yAxis'] = value;
    return {
      silent: true,
      symbol: 'none',
      lineStyle: { color: c.ink, type: 'dashed', width: 1, opacity: 0.75 },
      label: { color: c.ink, fontSize: 11, position: position || 'insideEndTop', formatter: chartText(name + ' ' + ctx.format(value, format)) },
      data: [at],
    };
  }

  /** A value axis that reaches a line drawn across it, when the data stays short of it (with room for its label). */
  function reachTarget(axis, value, lo, hi) {
    var room = function (v) {
      var step = niceStep(Math.abs(v) / 5);
      return Math.ceil((Math.abs(v) * 1.08) / step) * step;
    };
    if (value > hi) axis.max = room(value);
    if (value < lo) axis.min = -room(value);
  }

  /**
   * target="10000" on a bar or line chart: the line across it, named by target-label, the value axis
   * reaching it, and the chart's description saying it. Returns the mark for the first series, or null.
   */
  function chartTarget(ctx, axis, format, horizontal, values) {
    var target = ctx.number('target', NaN);
    if (!Number.isFinite(target)) return null;
    var lo = 0;
    var hi = 0;
    values.forEach(function (v) {
      if (v === null || v === undefined || !Number.isFinite(v)) return;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    });
    reachTarget(axis, target, lo, hi);
    return targetMark(ctx, target, ctx.attr('target-label') || ctx.t('chart.target'), format, horizontal);
  }

  /** The chart's description, with its reference line said too. */
  function saidTarget(ctx, chart, format) {
    var target = ctx.number('target', NaN);
    if (!Number.isFinite(target)) return;
    var host = chart.getDom();
    host.setAttribute('aria-label', (host.getAttribute('aria-label') || '') + ' ' + ctx.t('chart.targetAria', { name: ctx.attr('target-label') || ctx.t('chart.target'), value: ctx.format(target, format) }));
  }
})();
