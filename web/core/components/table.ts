import { checkColumn, checkFormat, columnSet, define, fail } from '../define';
import { seriesColors } from '../shared/colour';
import { delta } from '../shared/compare';
import { addTitle, join, make, spoken, truncatedNote } from '../shared/dom';
import { currenciesOf } from '../shared/format';
import { capHeight, clickOf, drillable, linkable, scrollable } from '../shared/interact';
import { pairs } from '../shared/rows';

/**
 * A cell of an editable table: a button that turns into a box with the value as it is in the data. Enter or
 * leaving the box saves it (ctx.saveEdit; the page is then drawn again with the data as it is now), Escape
 * puts the cell back. While it saves the cell says so; when it cannot, the reason stays beside the box.
 */
/** The cell someone is typing in, so that drawing the page again (its data came) does not lose what they typed. */
let typing = null;

function editableCell(ctx, td, name, column, label, row, key, kind) {
  let raw = row[column] === null || row[column] === undefined ? '' : String(row[column]);
  const id = JSON.stringify([name, key, column]);
  // The cell stays a cell of the table for screen readers; the button is inside it, with what it shows.
  const button = document.createElement('span');
  button.className = 'pt-edit-value';
  button.setAttribute('role', 'button');
  button.tabIndex = 0;
  while (td.firstChild) button.appendChild(td.firstChild);
  function describe() { button.setAttribute('aria-label', ctx.t('edit.cell', { column: label, value: raw || '—' })); }
  describe();
  td.classList.add('pt-editable');
  td.appendChild(button);
  function open(typed?) {
    if (td.querySelector('input')) return;
    const input = document.createElement('input');
    input.className = 'pt-edit-input';
    input.type = kind === 'date' ? 'date' : 'text';
    if (kind === 'number') input.inputMode = 'decimal';
    input.value = typed !== undefined ? typed : kind === 'date' ? raw.slice(0, 10) : raw;
    typing = { id: id, value: input.value };
    input.addEventListener('input', function () {
      if (typing && typing.id === id) typing.value = input.value;
    });
    input.setAttribute('aria-label', label);
    const note = document.createElement('span');
    note.className = 'pt-edit-note';
    note.setAttribute('role', 'status');
    td.replaceChildren(input, note);
    input.focus();
    if (typed === undefined) input.select();
    let done = false;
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
      const value = input.value.trim();
      if (value === raw) return back();
      done = true;
      leave();
      input.disabled = true;
      td.setAttribute('aria-busy', 'true');
      note.textContent = ctx.t('edit.saving');
      const values = {};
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
    const again = typing.value;
    setTimeout(function () { if (td.isConnected) open(again); }, 0);
  }
}

/** Tells screen readers what a table's search or sort just did, in a region of its own. */
function announcer(wrap) {
  const region = document.createElement('div');
  region.className = 'pt-sr-only';
  region.setAttribute('role', 'status');
  wrap.appendChild(region);
  return function (text) { region.textContent = text; };
}

// ---- pt-table ------------------------------------------------------------

/** Rows added by each "Show more". */
const TABLE_PAGE = 200;

/** Rows a table shows at most; the CSV download has the rest. */
const TABLE_CAP = 1000;

/** Milliseconds the search waits for typing to pause. */
const SEARCH_DELAY = 150;

/** The colours split-colors may name: the page's palette, grey, its accent and its tones. */
const SPLIT_COLORS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 'neutral', 'accent', 'good', 'bad', 'warn'];

/**
 * Colours of a split bar's parts (n is two or more): the palette's for categories; for parts in an
 * order (bands of time, steps of a scale) shades of one colour, the lightest first.
 */
function splitPalette(ctx, n, scale) {
  if (['accent', 'good', 'bad', 'warn'].indexOf(scale) < 0) return seriesColors(ctx, n, false);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push('color-mix(in srgb, var(--' + scale + ') ' + Math.round(25 + (75 * i) / (n - 1)) + '%, var(--surface))');
  }
  return out;
}

define('pt-table', {
  render: function (ctx) {
    const table = ctx.data();
    let columns = ctx.list('columns');
    if (!columns.length) columns = table.columns.map(function (col) { return col.name; });
    const headers = ctx.list('headers');
    const known = columnSet(table);
    /** "col:rest" pairs of a text attribute, each checked: the column must be in the data. */
    function columnPairs(attribute, example) {
      return ctx.list(attribute).map(function (pair) {
        const i = pair.indexOf(':');
        if (i <= 0) fail(ctx, 'attr.pair', { attribute: attribute, item: pair, example: example });
        return [pair.slice(0, i).trim(), pair.slice(i + 1).trim()];
      });
    }
    // Keyed by column names, which come from the data: no inherited keys.
    const formats = Object.create(null);
    columnPairs('formats', 'revenue:money').forEach(function (p) {
      checkFormat(ctx, known, 'formats', p[1]);
      formats[p[0]] = p[1];
    });
    const numeric = Object.create(null);
    columns.forEach(function (col) {
      const f = formats[col];
      numeric[col] = ctx.kind(col) === 'number' || Boolean(f && f !== 'text' && f !== 'date' && f !== 'datetime' && f !== 'month');
    });
    const maxRows = ctx.number('max-rows', 50);
    // Rows are added a page at a time, up to a cap; past it the CSV has them all.
    const cap = Math.max(TABLE_CAP, maxRows);
    const state: { sort: any; dir: number; query: string; limit: number; view?: any } = { sort: null, dir: 1, query: '', limit: maxRows };
    const details = Object.create(null);
    columnPairs('details', 'campaign:campaign_id').forEach(function (p) {
      checkColumn(ctx, known, 'details', p[0]);
      checkColumn(ctx, known, 'details', p[1]);
      details[p[0]] = p[1];
    });
    const chips = Object.create(null);
    ctx.list('chips').forEach(function (col) { chips[col] = true; });
    // bars: a bar in each cell, as long as its value against the largest shown.
    const bars = Object.create(null);
    ctx.list('bars').forEach(function (col) { bars[col] = true; });
    // split="won,lost,open": those columns as one bar of 100 % in a column of its own, after the others,
    // each part its share of the row's sum of them; a legend over the table names the parts.
    const split = ctx.list('split');
    split.forEach(function (col) { checkColumn(ctx, known, 'split', col); });
    if (split.length === 1) fail(ctx, 'table.splitOne');
    const splitLabels = ctx.list('split-labels');
    const splitHeader = ctx.attr('split-header') || ctx.t('table.split');
    const splitScale = ctx.attr('split-scale') || 'categories';
    // Without columns, the parts are not shown twice: as numbers and in the bar.
    if (!ctx.list('columns').length && split.length) columns = columns.filter(function (col) { return split.indexOf(col) < 0; });
    let splitColors = split.length ? splitPalette(ctx, split.length, splitScale) : [];
    // split-colors="s6,s1,neutral": a colour of the page for each part, when the parts mean something
    // (a sale green, a lead nobody reached grey); it takes the place of split-scale.
    const namedColors = split.length ? ctx.list('split-colors') : [];
    if (namedColors.length) {
      if (namedColors.length !== split.length) fail(ctx, 'table.splitColors', { parts: split.length, colors: namedColors.length });
      splitColors = namedColors.map(function (name) {
        if (SPLIT_COLORS.indexOf(name) < 0) fail(ctx, 'table.splitColor', { item: name });
        return 'var(--' + name + ')';
      });
    }
    // split-after="leads": the split's column comes after that one; by default, after the last.
    const splitAfter = split.length ? ctx.attr('split-after') || '' : '';
    if (splitAfter && columns.indexOf(splitAfter) < 0) fail(ctx, 'table.splitAfter', { column: splitAfter });
    const splitAt = !split.length ? -1 : splitAfter ? columns.indexOf(splitAfter) : columns.length - 1;
    /** A row's parts, a missing or negative one as nothing. */
    function splitValues(r) {
      return split.map(function (col) {
        const v = ctx.toNumber(r[col]);
        return v !== null && v > 0 ? v : 0;
      });
    }
    function sumOf(values) {
      return values.reduce(function (acc, v) { return acc + v; }, 0);
    }
    // lights="margin:up:0.3:0.15": a status by thresholds, with a word and a shape, not only a colour.
    const lights = Object.create(null);
    ctx.list('lights').forEach(function (item) {
      const parts = item.split(':').map(function (s) { return s.trim(); });
      const good = Number(parts[2]);
      const warn = Number(parts[3]);
      if (parts.length !== 4 || (parts[1] !== 'up' && parts[1] !== 'down') || parts[2] === '' || parts[3] === '' || !Number.isFinite(good) || !Number.isFinite(warn)) {
        fail(ctx, 'attr.lights', { item: item });
      }
      checkColumn(ctx, known, 'lights', parts[0]);
      lights[parts[0]] = { up: parts[1] === 'up', good: good, warn: warn };
    });
    function lightOf(rule, value) {
      const v = ctx.toNumber(value);
      if (v === null) return null;
      if (rule.up) return v >= rule.good ? 'good' : v >= rule.warn ? 'warn' : 'bad';
      return v <= rule.good ? 'good' : v <= rule.warn ? 'warn' : 'bad';
    }
    const highlight = ctx.attr('highlight');
    // Detail lists: drill-cells says which columns open it and with which value.
    const drill = ctx.attr('drill');
    const drillRow = pairs(ctx.list('drill-row'));
    drillRow.forEach(function (p) { checkColumn(ctx, known, 'drill-row', p[1]); });
    const drillCells = Object.create(null);
    pairs(ctx.list('drill-cells')).forEach(function (p) {
      checkColumn(ctx, known, 'drill-cells', p[0]);
      drillCells[p[0]] = p[1];
    });
    const drillParam = ctx.attr('drill-param') || 'figure';
    // edit: a table of the team's files the page lets people change; the cells of its columns change in place,
    // for whoever may change it (ctx.editable says nothing to a viewer, a shared link, or paper).
    const editName = ctx.attr('edit');
    const editDef = editName && ctx.editable ? ctx.editable(editName) : undefined;
    const editCols = Object.create(null);
    if (editDef) editDef.columns.forEach(function (c) { if (known.has(c)) editCols[c] = true; });
    // click-filters / click-tab: the cells of click-column (the first shown by default) set the page's filters.
    const clickRow = clickOf(ctx, known);
    const clickCol = clickRow ? ctx.attr('click-column') || columns[0] : null;
    if (clickCol) checkColumn(ctx, known, 'click-column', clickCol);
    function keyOf(r) {
      const key = {};
      editDef.key.forEach(function (k) { key[k] = r[k]; });
      return key;
    }
    // where: rows to show; total-row: rows shown at the bottom as totals, never sorted or searched.
    const where = ctx.attr('where');
    const totalRow = ctx.attr('total-row');
    const visible = where ? table.rows.filter(function (r) { return ctx.test(where, r); }) : table.rows;
    const totals = totalRow ? visible.filter(function (r) { return ctx.test(totalRow, r); }) : [];
    const bodyRows = totalRow ? visible.filter(function (r) { return !ctx.test(totalRow, r); }) : visible;
    // The split's parts are shares when every row's add up to one or to a hundred; otherwise they are
    // counts, and each part says its count as well as its share.
    const splitCounts = split.length > 0 && !visible.every(function (r) {
      const sum = sumOf(splitValues(r));
      return !(sum > 0) || Math.abs(sum - 1) <= 0.02 || Math.abs(sum - 100) <= 2;
    });
    // totals: columns added up in a total row over the rows shown (after search); ratios: derived from those sums.
    const sumCols = ctx.list('totals');
    // A ratio divides sums from totals (or ratios before it): anything else would stay blank.
    const summed = new Set(sumCols);
    const ratioDefs = ctx.list('ratios').map(function (item) {
      const m = /^([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\/\s*([A-Za-z_]\w*)(?:\s*\*\s*([0-9]+(?:\.[0-9]+)?))?$/.exec(item);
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
      const t = Object.create(null);
      sumCols.forEach(function (c) {
        t[c] = rows.reduce(function (acc, r) { return acc + (ctx.toNumber(r[c]) || 0); }, 0);
      });
      // A column of money in several currencies has no total; one in a single currency keeps it.
      const mixed = Object.create(null);
      sumCols.forEach(function (c) {
        const spec = formats[c] && formats[c].split(':');
        const codes = currenciesOf(ctx, formats[c], rows);
        if (codes.length > 1) {
          mixed[c] = true;
          t[c] = ctx.t('money.mixed');
        } else if (spec && spec.length === 2 && !/^[A-Z]{3}$/.test(spec[1]) && codes[0]) {
          t[spec[1]] = codes[0];
        }
      });
      ratioDefs.forEach(function (d) {
        const den = ctx.toNumber(t[d.den]);
        t[d.name] = mixed[d.num] || mixed[d.den] ? null : den ? (ctx.toNumber(t[d.num]) || 0) / den * d.factor : null;
      });
      t[columns[0]] = totalLabel(rows.length);
      return t;
    }
    // compare="spend:spend_prev:none, cpc:cpc_prev:down": change against the previous period.
    const compares = Object.create(null);
    ctx.list('compare').forEach(function (item) {
      const parts = item.split(':').map(function (s) { return s.trim(); });
      const better = parts[2] || 'none';
      if (parts.length < 2 || parts.length > 3 || ['up', 'down', 'none'].indexOf(better) < 0) fail(ctx, 'attr.compare', { item: item });
      checkColumn(ctx, known, 'compare', parts[0]);
      checkColumn(ctx, known, 'compare', parts[1]);
      compares[parts[0]] = { previous: parts[1], better: better };
    });

    const titleEl = addTitle(ctx);
    const wrap = document.createElement('div');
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

    let searchTimer = 0;
    const withSearch = ctx.bool('search', false);
    const withDownload = ctx.bool('download', false);
    if (withSearch || withDownload) {
      const tools = document.createElement('div');
      tools.className = 'pt-table-tools';
      if (withSearch) {
        const input = document.createElement('input');
        input.type = 'search';
        input.placeholder = ctx.t('table.search');
        input.setAttribute('aria-label', ctx.t('table.searchLabel'));
        // Typing redraws once it pauses, not on every key.
        input.addEventListener('input', function () {
          clearTimeout(searchTimer);
          searchTimer = setTimeout(function () {
            const query = input.value.trim().toLowerCase();
            if (query === state.query) return;
            state.query = query;
            state.limit = maxRows;
            const found = draw();
            say(query ? (found ? ctx.t('table.matches', { n: ctx.format(found, 'int') }) : ctx.t('table.noMatch')) : '');
          }, SEARCH_DELAY);
        });
        tools.appendChild(input);
      }
      if (withDownload) {
        const dl = document.createElement('button');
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
      const splitLegend = make('ul', 'pt-split-legend');
      splitLegend.setAttribute('aria-label', splitHeader);
      split.forEach(function (col, i) {
        const key = make('span', 'pt-split-key');
        key.setAttribute('aria-hidden', 'true');
        key.setAttribute('style', 'background: ' + splitColors[i]);
        const li = make('li');
        join(li, [key, make('span', null, splitLabels[i] || col)]);
        splitLegend.appendChild(li);
      });
      wrap.appendChild(splitLegend);
    }
    const el = document.createElement('table');
    if (titleEl) el.setAttribute('aria-labelledby', titleEl.id);
    const thead = document.createElement('thead');
    const tbody = document.createElement('tbody');
    const tfoot = document.createElement('tfoot');
    el.appendChild(thead);
    el.appendChild(tbody);
    el.appendChild(tfoot);
    const scroll = scrollable(ctx, el, titleEl);
    capHeight(ctx, scroll.frame);
    wrap.appendChild(scroll.frame);
    const say = announcer(wrap);
    // Under the table: how many rows are shown, and either more of them or the CSV.
    const paging = document.createElement('div');
    paging.className = 'pt-table-paging';
    const pagingText = document.createElement('span');
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'pt-table-more';
    const csv = document.createElement('button');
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
      const int = function (n) { return ctx.format(n, 'int'); };
      const capped = shown >= cap;
      pagingText.textContent = ctx.t(capped ? 'table.capped' : 'table.shown', { shown: int(shown), total: int(total) });
      more.hidden = capped;
      more.textContent = ctx.t('table.showMore', { n: int(Math.min(TABLE_PAGE, total - shown, cap - shown)) });
      csv.hidden = !capped;
      if (!paging.isConnected) wrap.appendChild(paging);
    }

    // The header is built once: sorting updates it in place, so the button
    // the person pressed keeps the keyboard focus.
    const headerCells = [];
    const headerRow = document.createElement('tr');
    columns.forEach(function (col, i) {
      const th = document.createElement('th');
      if (numeric[col]) th.className = 'num';
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = headers[i] || col;
      const mark = document.createElement('span');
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
        const on = state.sort === cell.col;
        cell.th.setAttribute('aria-sort', on ? (state.dir > 0 ? 'ascending' : 'descending') : 'none');
        cell.mark.textContent = on ? (state.dir > 0 ? '▲' : '▼') : '';
      });
    }

    function draw() {
      let rows = bodyRows;
      if (state.query) {
        rows = rows.filter(function (r) {
          return columns.concat(Object.keys(details).map(function (k) { return details[k]; })).some(function (col) {
            return String(r[col] === null || r[col] === undefined ? '' : r[col]).toLowerCase().indexOf(state.query) >= 0;
          });
        });
      }
      if (state.sort) {
        const col = state.sort;
        // Empty cells go last whichever way the column is sorted: a missing value is not a zero,
        // and should not sit among the top or the bottom of a ranking.
        rows = rows.slice().sort(function (a, b) {
          const x = numeric[col] ? ctx.toNumber(a[col]) : a[col];
          const y = numeric[col] ? ctx.toNumber(b[col]) : b[col];
          const noX = x === null || x === undefined || x === '';
          const noY = y === null || y === undefined || y === '';
          if (noX || noY) return noX === noY ? 0 : noX ? 1 : -1;
          if (numeric[col]) return ((x as number) - (y as number)) * state.dir;
          return String(x).localeCompare(String(y), ctx.locale) * state.dir;
        });
      }
      // What a download gives: all the rows found, not only those drawn so far.
      state.view = rows;
      const shown = rows.slice(0, state.limit);
      // The longest bar of each column is its largest value shown.
      const barMax = Object.create(null);
      Object.keys(bars).forEach(function (col) {
        barMax[col] = shown.reduce(function (acc, r) { return Math.max(acc, Math.abs(ctx.toNumber(r[col]) || 0)); }, 0);
      });
      tbody.textContent = '';
      tfoot.textContent = '';
      shown.forEach(function (r) { tbody.appendChild(rowOf(r)); });
      totals.forEach(function (r) {
        const tr = rowOf(r, false, rows.length);
        tr.classList.add('pt-total');
        tfoot.appendChild(tr);
      });
      if (sumCols.length && rows.length) {
        const sum = rowOf(totalOf(rows), true);
        sum.classList.add('pt-total');
        tfoot.appendChild(sum);
      }
      /** A row; a total row of the data (total-row) also says how many rows it adds up (counted). */
      function rowOf(r, computed?, counted?) {
        const tr = document.createElement('tr');
        const marked = highlight && ctx.test(highlight, r);
        if (marked) tr.className = 'pt-highlight';
        columns.forEach(function (col, ci) {
          const td = document.createElement('td');
          if (numeric[col]) td.className = 'num';
          if (ctx.mark) ctx.mark(td, { column: col, label: headers[ci] || col, row: r });
          if (computed && !(col in r)) {
            tr.appendChild(td);
            if (ci === splitAt) tr.appendChild(splitCell(r));
            return;
          }
          // A total row of the data whose first cell is empty is named as a computed one is.
          const unnamed = ci === 0 && counted !== undefined && (r[col] === null || r[col] === undefined || r[col] === '');
          // The label of a total row stays on one line ("Total (5 rows)").
          if (ci === 0 && (computed || unnamed)) td.className = (td.className ? td.className + ' ' : '') + 'pt-total-label';
          const text = ci === 0 && computed ? String(r[col]) : unnamed ? totalLabel(counted) : ctx.format(r[col], formats[col], r);
          if (chips[col] && r[col] !== null && r[col] !== undefined && r[col] !== '') {
            const chip = document.createElement('span');
            chip.className = 'chip';
            chip.textContent = text;
            td.appendChild(chip);
          } else if (clickCol === col && !computed && !editCols[col] && r[col] !== null && r[col] !== undefined && r[col] !== '') {
            const go = document.createElement('span');
            go.textContent = text;
            linkable(ctx, go, function () { clickRow(r); });
            td.appendChild(go);
          } else if (drill && !computed && col in drillCells && !editCols[col] && ctx.toNumber(r[col])) {
            const link = document.createElement('span');
            link.textContent = text;
            const inputs = Object.create(null);
            drillRow.forEach(function (p) { inputs[p[0]] = r[p[1]]; });
            inputs[drillParam] = drillCells[col];
            const rowLabel = columns.filter(function (c) { return !numeric[c]; }).map(function (c) { return r[c]; }).filter(Boolean).join(' · ');
            drillable(ctx, link, function () { ctx.drill(drill, inputs, (headers[ci] || col) + (rowLabel ? ' · ' + rowLabel : '')); });
            td.appendChild(link);
          } else {
            td.textContent = text;
          }
          if (editDef && !computed && editCols[col]) editableCell(ctx, td, editName, col, headers[ci] || col, r, keyOf(r), ctx.kind(col));
          const cmp = compares[col];
          if (cmp) {
            const d = delta(ctx, r[col], r[cmp.previous], cmp.better, formats[col], r, undefined, ctx.attr('change'));
            if (d) {
              td.appendChild(document.createElement('br'));
              td.appendChild(d);
            }
          }
          const sub = details[col];
          if (sub && r[sub] !== null && r[sub] !== undefined && r[sub] !== '') {
            const small = document.createElement('span');
            small.className = 'pt-cell-sub';
            small.textContent = String(r[sub]);
            td.appendChild(small);
          }
          const rule = lights[col];
          const status = rule && !computed ? lightOf(rule, r[col]) : null;
          if (status) {
            const light = document.createElement('span');
            light.className = 'pt-light ' + status;
            light.setAttribute('role', 'img');
            light.setAttribute('aria-label', ctx.t('light.' + status));
            light.title = ctx.t('light.' + status);
            // On a touch screen (no hover title), the word beside the sign.
            light.setAttribute('data-word', ctx.t('light.' + status));
            light.textContent = status === 'good' ? '●' : status === 'warn' ? '▲' : '■';
            td.insertBefore(light, td.firstChild);
          }
          const n = bars[col] && !computed ? ctx.toNumber(r[col]) : null;
          if (n !== null && barMax[col]) {
            // The value and its bar side by side; the bar says nothing to a screen reader the number does not.
            const cell = document.createElement('div');
            cell.className = 'pt-bar-cell';
            const track = document.createElement('span');
            track.className = 'pt-cell-bar' + (n < 0 ? ' neg' : '');
            track.setAttribute('aria-hidden', 'true');
            const fill = document.createElement('span');
            fill.style.width = Math.round((Math.abs(n) / barMax[col]) * 100) + '%';
            track.appendChild(fill);
            const value = document.createElement('span');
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
          const flag = document.createElement('span');
          flag.className = 'pt-sr-only';
          flag.textContent = ctx.t('table.highlighted') + ': ';
          tr.firstChild.insertBefore(flag, tr.firstChild.firstChild);
        }
        return tr;
      }
      /** The row's parts as one bar of 100 %; a row whose parts add up to nothing has an empty cell. */
      function splitCell(r) {
        const td = make('td', 'pt-split-cell');
        const values = splitValues(r);
        const sum = sumOf(values);
        if (!(sum > 0)) return td;
        if (ctx.mark) ctx.mark(td, { column: split[0], label: splitHeader, row: r });
        const bar = make('span', 'pt-split');
        bar.setAttribute('aria-hidden', 'true');
        const said = [];
        split.forEach(function (col, i) {
          if (!values[i]) return;
          const text = (splitLabels[i] || col) + ': ' + (splitCounts ? ctx.format(values[i], formats[col] || 'num', r) + ' · ' : '') + ctx.format(values[i] / sum, 'ratio');
          const part = make('span');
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
        const tr = document.createElement('tr');
        const td = document.createElement('td');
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
