import { reducedMotion } from './dom';
import { scrollable } from './interact';
import { eventNotes, eventsSaid } from './events';

/** A chart's drawing width, for choices that depend on the room it has. */
export function widthOf(chart) {
  return chart.getWidth() || chart.getDom().clientWidth || 600;
}

/** Characters of the longest text, for room a label column needs. */
export function longest(texts) {
  return texts.reduce(function (m, t) { return Math.max(m, String(t).length); }, 0);
}

export function baseOption(ctx): any {
  const c = ctx.theme.color;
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

export function legend(ctx): any {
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
export function pointsOnHover(ctx, chart, axis, pointAt) {
  if (!ctx.hover) return;
  chart.off('updateAxisPointer');
  chart.off('globalout');
  chart.on('updateAxisPointer', function (e) {
    const info = (e.axesInfo || []).filter(function (a) { return a.axisDim === axis; })[0];
    ctx.hover(info && typeof info.value === 'number' ? pointAt(info.value) : null);
  });
  chart.on('globalout', function () { ctx.hover(null); });
}

/**
 * The same for charts of single items (a cell, a day, a point, a bar of a timeline): the item under the
 * pointer, so a person can select it and ask about it. toPoint(params) gives { label, column, row } or null.
 */
export function itemsOnHover(ctx, chart, toPoint) {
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
export function chartText(text) {
  const s = String(text);
  return Object.prototype.hasOwnProperty.call(Object.prototype, s) ? s + '⁠' : s;
}

export function startChart(ctx, height?) {
  const echarts = ctx.libs.echarts;
  if (!echarts) {
    ctx.showError(ctx.t('chart.unavailable'));
    return null;
  }
  const host = document.createElement('div');
  host.className = 'pt-chart';
  host.style.height = ctx.number('height', height || 280) + 'px';
  // A drawing says nothing to a screen reader: the chart is one image with a description (see describe).
  host.setAttribute('role', 'img');
  ctx.el.appendChild(host);
  const chart = echarts.init(host, null, { renderer: 'svg' });
  ctx.onResize(function () { chart.resize(); });
  return chart;
}

/**
 * The chart in words, for screen readers: what it is, its title, its extent and,
 * for each series (up to 8), its first, last, lowest and highest values.
 */
export function describe(ctx, chart, kind, labels, lines, format) {
  const title = ctx.attr('title');
  const parts = [ctx.t(kind) + (title ? ': ' + title : '')];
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
    let first = -1;
    let last = -1;
    let min = -1;
    let max = -1;
    line.data.forEach(function (v, i) {
      if (v === null || v === undefined) return;
      if (first < 0) first = i;
      last = i;
      if (min < 0 || v < line.data[min]) min = i;
      if (max < 0 || v > line.data[max]) max = i;
    });
    if (first < 0) return;
    // A series may be measured its own way (the lines of a combined chart, on their axis).
    const fmt = line.format || format;
    const at = function (i) { return ctx.format(line.data[i], fmt); };
    parts.push(ctx.t('chart.series', { name: line.name, first: at(first), last: at(last), min: at(min), minAt: labels[min], max: at(max), maxAt: labels[max] }));
  });
  // The team's events it marks (events="on"), with where each falls.
  const events = eventsSaid(ctx, chart, function (i) { return labels[i]; });
  if (events) parts.push(events);
  chart.getDom().setAttribute('aria-label', parts.join('. ') + '.');
  dataView(ctx, chart, labels, lines, format);
}

/** Each chart's table and keys, kept with its drawing so a redraw (another measure) updates them. */
const views = new WeakMap();

let viewIds = 0;

/** At most this many rows in a chart's table: a year of days fits. */
const VIEW_ROWS = 400;

/**
 * The chart's numbers for those who cannot use a drawing: a "Show the data as a table" link under it,
 * and the chart itself focusable, its points one by one with the arrow keys (the tooltip follows).
 * labels name the rows, in the order the keys go through them; each line is a column ({ name, data, format? }).
 * tip(i) is where the tooltip of row i is (seriesIndex and dataIndex), for charts whose rows are not the
 * points of their first series (a scatter's groups, a treemap's boxes).
 */
export function dataView(ctx, chart, labels, lines, format, tip?) {
  const host = chart.getDom();
  let view = views.get(host);
  if (!view) {
    const bar = document.createElement('div');
    bar.className = 'pt-data-view';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'pt-link';
    const box = document.createElement('div');
    box.className = 'pt-data-table';
    box.id = 'pt-data-' + ++viewIds;
    box.hidden = true;
    toggle.setAttribute('aria-controls', box.id);
    bar.appendChild(toggle);
    host.insertAdjacentElement('afterend', bar);
    bar.insertAdjacentElement('afterend', box);
    view = { toggle: toggle, box: box, open: false, at: -1 };
    views.set(host, view);
    const label = function () {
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
      const n = view.labels.length;
      if (!n) return;
      const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? Math.min(n - 1, view.at + 1)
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
      chart.dispatchAction(Object.assign({ type: 'showTip' }, view.tip ? view.tip(next) : { seriesIndex: 0, dataIndex: next }));
    });
    host.addEventListener('blur', function () { chart.dispatchAction({ type: 'hideTip' }); });
  }
  view.labels = labels;
  view.tip = tip || null;
  // The events it marks, as a column of the table: its rows are the chart's categories.
  view.events = eventNotes(chart);
  view.lines = lines.slice(0, MAX_LINES);
  view.format = format;
  view.at = -1;
  function fill(v) {
    v.box.hidden = !v.open;
    v.box.textContent = '';
    if (!v.open) return;
    const table = document.createElement('table');
    table.className = 'pt-table';
    const caption = document.createElement('caption');
    caption.className = 'pt-sr-only';
    caption.textContent = ctx.attr('title') || ctx.t('table.name');
    table.appendChild(caption);
    const head = document.createElement('tr');
    [''].concat(v.lines.map(function (l) { return l.name; })).forEach(function (text, i) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = text;
      if (i > 0) th.className = 'num';
      head.appendChild(th);
    });
    if (v.events) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = ctx.t('chart.events');
      head.appendChild(th);
    }
    const thead = document.createElement('thead');
    thead.appendChild(head);
    table.appendChild(thead);
    const body = document.createElement('tbody');
    v.labels.slice(0, VIEW_ROWS).forEach(function (name, i) {
      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = name;
      tr.appendChild(th);
      v.lines.forEach(function (l) {
        const td = document.createElement('td');
        td.className = 'num';
        const value = l.data[i];
        td.textContent = value === null || value === undefined ? '–' : ctx.format(value, l.format || v.format);
        tr.appendChild(td);
      });
      if (v.events) {
        const td = document.createElement('td');
        td.textContent = v.events.get(i) || '';
        tr.appendChild(td);
      }
      body.appendChild(tr);
    });
    table.appendChild(body);
    const frame = scrollable(ctx, table, null);
    v.box.appendChild(frame.frame);
    frame.update();
    if (v.labels.length > VIEW_ROWS) {
      const more = document.createElement('div');
      more.className = 'pt-chart-note';
      more.textContent = ctx.t('loop.capped', { n: ctx.format(VIEW_ROWS, 'int'), total: ctx.format(v.labels.length, 'int') });
      v.box.appendChild(more);
    }
  }
  if (view.open) fill(view);
}

// ---- pt-bar-chart --------------------------------------------------------

/** Categories a bar chart draws when the page sets no limit. */
export const BAR_LIMIT = 50;

// ---- pt-line-chart -------------------------------------------------------

export const MAX_LINES = 8;
