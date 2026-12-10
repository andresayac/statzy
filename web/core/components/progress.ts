import { define, fail } from '../define';
import { addTitle, empty, make, truncatedNote } from '../shared/dom';
import { currenciesOf } from '../shared/format';
import { SVG } from '../shared/spark';

// ---- pt-progress ---------------------------------------------------------

/** Bars a progress list shows at most. */
const PROGRESS_LIMIT = 30;

/** One bar of progress: a group's value against its goal, or against a limit it should stay under. */
function progressItem(ctx, group, o) {
  const rows = group.rows;
  const item = document.createElement('div');
  item.className = 'pt-progress-item';
  const head = document.createElement('div');
  head.className = 'pt-progress-head';
  const name = document.createElement('span');
  name.className = 'pt-progress-label';
  name.textContent = group.label;
  const figure = document.createElement('span');
  figure.className = 'pt-progress-figure';
  head.appendChild(name);
  head.appendChild(figure);
  item.appendChild(head);
  const v = ctx.toNumber(ctx.aggregate(rows.map(function (r) { return r[o.value]; }), o.agg));
  const g = o.goal ? ctx.toNumber(ctx.aggregate(rows.map(function (r) { return r[o.goal]; }), o.goalAgg)) : o.target;
  const show = function (n) { return ctx.format(n, o.format, rows); };
  // Amounts in several currencies are not added up, so there is no progress to show.
  if (currenciesOf(ctx, o.format, rows).length > 1) {
    figure.textContent = ctx.t('money.mixed');
    return item;
  }
  if (v === null || !(g > 0)) {
    figure.textContent = v === null ? '–' : show(v);
    const none = document.createElement('div');
    none.className = 'pt-progress-foot';
    none.textContent = ctx.t('progress.noGoalValue');
    item.appendChild(none);
    return item;
  }
  figure.textContent = ctx.t('progress.of', { value: show(v), goal: show(g) });
  const ratio = v / g;
  const pct = ctx.format(ratio, 'ratio');
  const track = document.createElement('div');
  track.className = 'pt-progress-track';
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', String(Math.round(Math.max(0, Math.min(ratio, 1)) * 100)));
  track.setAttribute('aria-valuetext', ctx.t('progress.aria', { pct: pct }));
  track.setAttribute('aria-label', group.label || o.value);
  const overLimit = o.limit && ratio > 1;
  if (o.ring) {
    // A ring that closes as the goal is reached, the share in its middle, above the name.
    item.classList.add('is-ring');
    track.className = 'pt-progress-ring';
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 80 80');
    svg.setAttribute('aria-hidden', 'true');
    const around = 2 * Math.PI * 34;
    ([['pt-progress-ring-ground', around], ['pt-progress-ring-fill' + (overLimit ? ' bad' : ''), Math.max(0, Math.min(ratio, 1)) * around]] as [string, number][]).forEach(function (p) {
      const circle = document.createElementNS(SVG, 'circle');
      circle.setAttribute('class', p[0]);
      circle.setAttribute('cx', '40');
      circle.setAttribute('cy', '40');
      circle.setAttribute('r', '34');
      circle.setAttribute('stroke-dasharray', p[1].toFixed(2) + ' ' + around.toFixed(2));
      circle.setAttribute('transform', 'rotate(-90 40 40)');
      svg.appendChild(circle);
    });
    track.appendChild(svg);
    const middle = make('span', 'pt-progress-ring-share', ctx.format(ratio, 'ratio'));
    middle.setAttribute('aria-hidden', 'true');
    track.appendChild(middle);
    item.insertBefore(track, head);
  } else {
    const fill = document.createElement('div');
    fill.className = 'pt-progress-fill';
    fill.style.width = Math.max(0, Math.min(ratio, 1)) * 100 + '%';
    if (overLimit) fill.classList.add('bad');
    track.appendChild(fill);
    item.appendChild(track);
  }
  const foot = document.createElement('div');
  foot.className = 'pt-progress-foot';
  const share = document.createElement('strong');
  share.textContent = pct;
  const status = document.createElement('span');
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
    const table = ctx.data();
    const target = ctx.number('target', NaN);
    const o = {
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
    const by = ctx.attr('by');
    const groups = [];
    if (by) {
      const index = new Map();
      table.rows.forEach(function (r) {
        const key = r[by] === null || r[by] === undefined || r[by] === '' ? '–' : String(r[by]);
        let group = index.get(key);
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
    const list = document.createElement('div');
    list.className = 'pt-progress-list' + (o.ring ? ' is-rings' : '');
    groups.slice(0, PROGRESS_LIMIT).forEach(function (group) { list.appendChild(progressItem(ctx, group, o)); });
    ctx.el.appendChild(list);
    if (groups.length > PROGRESS_LIMIT) {
      const more = document.createElement('div');
      more.className = 'pt-chart-note';
      more.textContent = ctx.t('progress.limited', { n: ctx.format(PROGRESS_LIMIT, 'int'), total: ctx.format(groups.length, 'int') });
      ctx.el.appendChild(more);
    }
    truncatedNote(ctx, table, true);
  },
});
