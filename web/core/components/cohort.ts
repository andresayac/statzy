import { define } from '../define';
import { tint } from '../shared/colour';
import { addTitle, empty, make, nameOf, note, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';
import { capHeight, scrollable } from '../shared/interact';
import { categoryLabels, inOrder } from '../shared/rows';

// ---- pt-cohort -------------------------------------------------------------

/** Cohorts (the latest) and periods (the first) a cohort table shows at most. */
const COHORT_ROWS = 36;

const COHORT_PERIODS = 24;

define('pt-cohort', {
  render: function (ctx) {
    const table = ctx.data();
    const cohortCol = ctx.attr('cohort');
    const periodCol = ctx.attr('period');
    const valueCol = ctx.attr('value');
    const asShare = ctx.attr('show') !== 'value';
    const titleEl = addTitle(ctx);
    if (!table.rows.length) return empty(ctx);
    const format = fixFormat(ctx, ctx.attr('format'), table.rows);
    if (format === null) return mixedCurrencies(ctx);
    // Cohorts and periods in their order: dates and numbers sorted, other names as they come.
    const byCohort = inOrder(ctx, cohortCol, table.rows);
    const cohortNames = categoryLabels(ctx, cohortCol, byCohort);
    const index = new Map();
    let cohorts = [];
    byCohort.forEach(function (r, i) {
      const key = nameOf(r[cohortCol]);
      let cohort = index.get(key);
      if (!cohort) {
        cohort = { label: cohortNames[i], cells: new Map() };
        index.set(key, cohort);
        cohorts.push(cohort);
      }
      const period = nameOf(r[periodCol]);
      let cell = cohort.cells.get(period);
      if (!cell) {
        cell = { value: 0, rows: [], any: false };
        cohort.cells.set(period, cell);
      }
      const v = ctx.toNumber(r[valueCol]);
      if (v !== null) {
        cell.value += v;
        cell.any = true;
      }
      cell.rows.push(r);
    });
    const byPeriod = inOrder(ctx, periodCol, table.rows);
    const periodNames = categoryLabels(ctx, periodCol, byPeriod);
    let periods = [];
    const known = new Set();
    byPeriod.forEach(function (r, i) {
      const key = nameOf(r[periodCol]);
      if (known.has(key)) return;
      known.add(key);
      periods.push({ key: key, label: periodNames[i] });
    });
    const allCohorts = cohorts.length;
    const allPeriods = periods.length;
    cohorts = cohorts.slice(-COHORT_ROWS);
    periods = periods.slice(0, COHORT_PERIODS);
    // A cohort's size is what it had in its first period with data: every later cell is a share of it.
    cohorts.forEach(function (cohort) {
      cohort.start = null;
      cohort.base = null;
      periods.some(function (period) {
        const c = cohort.cells.get(period.key);
        if (!c || !c.any) return false;
        cohort.start = period.key;
        cohort.base = c.value;
        return true;
      });
    });
    const valueAt = function (cohort, period) {
      const cell = cohort.cells.get(period.key);
      if (!cell || !cell.any) return null;
      if (!asShare) return cell.value;
      return cohort.base > 0 ? cell.value / cohort.base : null;
    };
    // Shades: a share of the cohort from none to all of it; plain values from the smallest to the largest.
    let low = asShare ? 0 : Infinity;
    let high = asShare ? 1 : -Infinity;
    if (!asShare) {
      cohorts.forEach(function (cohort) {
        periods.forEach(function (period) {
          const v = valueAt(cohort, period);
          if (v === null) return;
          if (v < low) low = v;
          if (v > high) high = v;
        });
      });
    }
    const accent = ctx.theme.color.accent;
    const shade = function (td, v) {
      const share = high > low ? Math.max(0, Math.min((v - low) / (high - low), 1)) : 0.5;
      td.style.backgroundColor = tint(accent, 0.05 + share * 0.4);
    };
    const show = function (v, rows) { return asShare ? ctx.format(v, 'ratio') : ctx.format(v, format, rows); };

    const wrap = make('div', 'pt-table pt-pivot pt-cohort');
    const tableEl = document.createElement('table');
    if (titleEl) tableEl.setAttribute('aria-labelledby', titleEl.id);
    const cell = function (tag, text, cls, scope?) {
      const c = make(tag, cls, text);
      if (scope) c.setAttribute('scope', scope);
      return c;
    };
    const head = document.createElement('tr');
    head.appendChild(cell('th', ctx.attr('cohort-label') || cohortCol, '', 'col'));
    if (asShare) head.appendChild(cell('th', ctx.t('cohort.size'), 'num', 'col'));
    const word = ctx.attr('period-label');
    periods.forEach(function (period) { head.appendChild(cell('th', (word ? word + ' ' : '') + period.label, 'num', 'col')); });
    const thead = document.createElement('thead');
    thead.appendChild(head);
    tableEl.appendChild(thead);
    const tbody = document.createElement('tbody');
    cohorts.forEach(function (cohort) {
      const tr = document.createElement('tr');
      tr.appendChild(cell('th', cohort.label, '', 'row'));
      if (asShare) tr.appendChild(cell('td', cohort.base === null ? '' : ctx.format(cohort.base, format, table.rows), 'num'));
      periods.forEach(function (period) {
        const v = valueAt(cohort, period);
        const td = cell('td', v === null ? '' : show(v, cohort.cells.get(period.key).rows), 'num');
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
      const foot = document.createElement('tr');
      foot.appendChild(cell('th', ctx.t('cohort.average'), '', 'row'));
      if (asShare) foot.appendChild(cell('td', '', 'num'));
      periods.forEach(function (period) {
        let sum = 0;
        let over = 0;
        cohorts.forEach(function (cohort) {
          const c = cohort.cells.get(period.key);
          if (!c || !c.any || (asShare && !(cohort.base > 0))) return;
          sum += c.value;
          over += asShare ? cohort.base : 1;
        });
        const td = cell('td', over > 0 ? show(sum / over, table.rows) : '', 'num');
        if (over > 0 && !(asShare && sum === over)) shade(td, sum / over);
        foot.appendChild(td);
      });
      const tfoot = document.createElement('tfoot');
      tfoot.appendChild(foot);
      tableEl.appendChild(tfoot);
    }
    const scroll = scrollable(ctx, tableEl, titleEl);
    capHeight(ctx, scroll.frame);
    wrap.appendChild(scroll.frame);
    ctx.el.appendChild(wrap);
    scroll.update();
    if (allCohorts > cohorts.length) note(ctx, ctx.t('cohort.limited', { n: ctx.format(cohorts.length, 'int'), total: ctx.format(allCohorts, 'int') }));
    if (allPeriods > periods.length) note(ctx, ctx.t('cohort.periodsLimited', { n: ctx.format(periods.length, 'int'), total: ctx.format(allPeriods, 'int') }));
    truncatedNote(ctx, table, true);
  },
});
