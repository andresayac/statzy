import { define } from '../define';
import { tint } from '../shared/colour';
import { addTitle, empty, truncatedNote } from '../shared/dom';
import { capHeight, scrollable } from '../shared/interact';
import { dateLabels, inOrder } from '../shared/rows';

// ---- pt-pivot ------------------------------------------------------------

/** Rows a pivot table shows at most. */
const PIVOT_ROWS = 500;

define('pt-pivot', {
  render: function (ctx) {
    const table = ctx.data();
    const rowCols = ctx.list('rows');
    const colCol = ctx.attr('columns');
    const valueCol = ctx.attr('value');
    const agg = ctx.attr('aggregate') || 'sum';
    const format = ctx.attr('format');
    const showTotals = ctx.bool('totals', true);
    const heat = ctx.bool('heat', false);
    const maxCols = Math.max(1, ctx.number('max-columns', 24));
    const sort = ctx.attr('sort') || 'none';
    // subtotals: with two or more row columns, a row after each value of the first that adds it up.
    const subtotals = ctx.bool('subtotals', false) && rowCols.length > 1;
    const headers = ctx.list('headers');
    const titleEl = addTitle(ctx);
    if (!table.rows.length) return empty(ctx);
    const name = function (v) { return v === null || v === undefined || v === '' ? '–' : String(v); };
    const valuesOf = function (rows) { return ctx.aggregate(rows.map(function (r) { return r[valueCol]; }), agg); };
    // Columns in the order of the dates or numbers they hold, or as they come.
    const colKeys = [];
    const seen = new Set();
    inOrder(ctx, colCol, table.rows).forEach(function (r) {
      const k = name(r[colCol]);
      if (!seen.has(k)) {
        seen.add(k);
        colKeys.push(k);
      }
    });
    const kept = colKeys.slice(0, maxCols);
    const keptSet = new Set(kept);
    const dateLabel = dateLabels(ctx, colCol, kept);
    const colLabel = function (k) { return dateLabel && k !== '–' ? dateLabel(k) : k; };
    // One row per combination of the row columns; each cell keeps the rows it combines.
    let groups = [];
    const byKey = new Map();
    const colRows = new Map();
    table.rows.forEach(function (r) {
      const parts = rowCols.map(function (c) { return name(r[c]); });
      const key = JSON.stringify(parts);
      let group = byKey.get(key);
      if (!group) {
        group = { parts: parts, cells: new Map(), rows: [] };
        byKey.set(key, group);
        groups.push(group);
      }
      group.rows.push(r);
      const ck = name(r[colCol]);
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
    let blocks = null;
    if (subtotals) {
      const byFirst = new Map();
      groups.forEach(function (group) {
        const k = group.parts[0];
        if (!byFirst.has(k)) byFirst.set(k, { key: k, groups: [], rows: [] });
        const block = byFirst.get(k);
        block.groups.push(group);
        block.rows = block.rows.concat(group.rows);
      });
      blocks = Array.from(byFirst.values());
      blocks.forEach(function (b) { b.total = valuesOf(b.rows); });
      if (sort === 'total') blocks.sort(function (a, b) { return (ctx.toNumber(b.total) || 0) - (ctx.toNumber(a.total) || 0); });
      groups = blocks.reduce(function (acc, b) { return acc.concat(b.groups); }, []);
    }
    const shown = groups.slice(0, PIVOT_ROWS);
    const cellValue = function (rows) { return rows ? valuesOf(rows) : null; };
    // Heat: cells shaded from the smallest to the largest of them, so close values still read apart;
    // empty cells and totals stay plain.
    let low = Infinity;
    let high = -Infinity;
    if (heat) {
      shown.forEach(function (group) {
        kept.forEach(function (k) {
          const rows = group.cells.get(k);
          const n = rows ? ctx.toNumber(cellValue(rows)) : null;
          if (n === null) return;
          if (n < low) low = n;
          if (n > high) high = n;
        });
      });
    }
    const accent = ctx.theme.color.accent;
    const wrap = document.createElement('div');
    wrap.className = 'pt-table pt-pivot';
    const tableEl = document.createElement('table');
    if (titleEl) tableEl.setAttribute('aria-labelledby', titleEl.id);
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    const th = function (text, cls?, scope?) {
      const cell = document.createElement('th');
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
    const tbody = document.createElement('tbody');
    const shownSet = new Set(shown);
    /** The subtotal row of a block: every row of its first value, also those not shown. */
    const subtotalRow = function (block) {
      const tr = document.createElement('tr');
      tr.className = 'pt-pivot-subtotal';
      const label = th(ctx.t('pivot.subtotal', { name: block.key }), '', 'row');
      label.colSpan = rowCols.length;
      tr.appendChild(label);
      kept.forEach(function (k) {
        const rows = block.rows.filter(function (r) { return name(r[colCol]) === k; });
        const td = document.createElement('td');
        td.className = 'num';
        if (rows.length) td.textContent = ctx.format(valuesOf(rows), format, rows);
        tr.appendChild(td);
      });
      if (showTotals) {
        const total = document.createElement('td');
        total.className = 'num pt-pivot-total';
        total.textContent = ctx.format(block.total, format, block.rows);
        tr.appendChild(total);
      }
      return tr;
    };
    const lastOf = new Map();
    if (blocks) blocks.forEach(function (b) { lastOf.set(b.groups[b.groups.length - 1], b); });
    shown.forEach(function (group) {
      const tr = document.createElement('tr');
      group.parts.forEach(function (part, i) {
        if (i === 0) tr.appendChild(th(part, '', 'row'));
        else {
          const td = document.createElement('td');
          td.textContent = part;
          tr.appendChild(td);
        }
      });
      kept.forEach(function (k) {
        const td = document.createElement('td');
        td.className = 'num';
        const rows = group.cells.get(k);
        if (rows) {
          const v = cellValue(rows);
          td.textContent = ctx.format(v, format, rows);
          const n = ctx.toNumber(v);
          if (heat && n !== null && high > -Infinity) {
            // All cells alike: one middle shade.
            const share = high > low ? (n - low) / (high - low) : 0.5;
            td.style.backgroundColor = tint(accent, 0.06 + share * 0.3);
          }
          if (ctx.mark) ctx.mark(td, { label: group.parts.join(' · ') + ' · ' + colLabel(k), column: valueCol, row: rows[0] });
        }
        tr.appendChild(td);
      });
      if (showTotals) {
        const total = document.createElement('td');
        total.className = 'num pt-pivot-total';
        total.textContent = ctx.format(group.total, format, group.rows);
        tr.appendChild(total);
      }
      tbody.appendChild(tr);
      const block = lastOf.get(group);
      if (block) tbody.appendChild(subtotalRow(block));
    });
    // A block cut by the row limit still ends with its subtotal.
    if (blocks && shown.length) {
      const lastBlock = blocks.filter(function (b) { return b.groups.some(function (g) { return shownSet.has(g); }); }).pop();
      if (lastBlock && !shownSet.has(lastBlock.groups[lastBlock.groups.length - 1])) tbody.appendChild(subtotalRow(lastBlock));
    }
    tableEl.appendChild(tbody);
    if (showTotals) {
      const tfoot = document.createElement('tfoot');
      const footRow = document.createElement('tr');
      const label = th(ctx.t('pivot.total'), '', 'row');
      if (rowCols.length > 1) label.colSpan = rowCols.length;
      footRow.appendChild(label);
      kept.forEach(function (k) {
        const td = document.createElement('td');
        td.className = 'num';
        const rows = colRows.get(k) || [];
        td.textContent = ctx.format(valuesOf(rows), format, rows);
        footRow.appendChild(td);
      });
      const grand = document.createElement('td');
      grand.className = 'num pt-pivot-total';
      grand.textContent = ctx.format(valuesOf(table.rows), format, table.rows);
      footRow.appendChild(grand);
      tfoot.appendChild(footRow);
      tableEl.appendChild(tfoot);
    }
    const scroll = scrollable(ctx, tableEl, titleEl);
    capHeight(ctx, scroll.frame);
    wrap.appendChild(scroll.frame);
    ctx.el.appendChild(wrap);
    scroll.update();
    if (colKeys.length > kept.length) {
      const cols = document.createElement('div');
      cols.className = 'pt-chart-note';
      cols.textContent = ctx.t('pivot.columnsLimited', { n: ctx.format(kept.length, 'int'), total: ctx.format(colKeys.length, 'int') });
      ctx.el.appendChild(cols);
    }
    if (groups.length > shown.length) {
      const more = document.createElement('div');
      more.className = 'pt-chart-note';
      more.textContent = ctx.t('pivot.rowsLimited', { n: ctx.format(shown.length, 'int'), total: ctx.format(groups.length, 'int') });
      ctx.el.appendChild(more);
    }
    truncatedNote(ctx, table, true);
  },
});
