import { columnSet, define } from '../define';
import { statusTag, tonesOf } from '../shared/colour';
import { addTitle, between, empty, join, make, nameOf, nextId, note, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';
import { clickOf, linkable, scrollable } from '../shared/interact';

// ---- pt-board --------------------------------------------------------------

/** Cards a column shows at most, and columns a board draws at most. */
const BOARD_CARDS = 8;

const BOARD_STAGES = 12;

define('pt-board', {
  render: function (ctx) {
    const table = ctx.data();
    const stageCol = ctx.attr('stage');
    const nameCol = ctx.attr('name');
    const subCol = ctx.attr('subtitle');
    const valueCol = ctx.attr('value');
    const whoCol = ctx.attr('who');
    const statusCol = ctx.attr('status');
    const ageCol = ctx.attr('age');
    const stuck = ctx.number('stuck', NaN);
    const tones = tonesOf(ctx);
    const open = clickOf(ctx, columnSet(table));
    const titleEl = addTitle(ctx);
    if (!table.rows.length) return empty(ctx);
    const format = fixFormat(ctx, ctx.attr('format'), table.rows);
    if (format === null) return mixedCurrencies(ctx);
    // The stages the page names, in its order and even when empty; then the others, as they come.
    const index = new Map();
    const stages = [];
    const stage = function (name) {
      let s = index.get(name);
      if (!s) {
        s = { name: name, rows: [], total: 0 };
        index.set(name, s);
        stages.push(s);
      }
      return s;
    };
    ctx.list('stages').forEach(stage);
    table.rows.forEach(function (r) {
      const s = stage(nameOf(r[stageCol]));
      s.rows.push(r);
      if (valueCol) s.total += ctx.toNumber(r[valueCol]) || 0;
    });
    const sort = ctx.attr('sort') || 'none';
    const key = sort === 'value' ? valueCol : sort === 'age' ? ageCol : null;
    if (key) {
      stages.forEach(function (s) {
        s.rows = s.rows.slice().sort(function (a, b) { return (ctx.toNumber(b[key]) || 0) - (ctx.toNumber(a[key]) || 0); });
      });
    }
    const perStage = between(ctx, 'limit', BOARD_CARDS, 1, 50);
    const shown = stages.slice(0, BOARD_STAGES);
    const board = make('div', 'pt-board');
    shown.forEach(function (s) {
      const column = make('section', 'pt-board-col');
      const head = make('div', 'pt-board-head');
      const name = make('span', 'pt-board-stage', s.name);
      name.id = 'pt-board-' + nextId();
      column.setAttribute('aria-labelledby', name.id);
      const count = make('span', 'pt-board-count', ctx.format(s.rows.length, 'int'));
      count.setAttribute('aria-label', ctx.t('board.items', { n: s.rows.length }));
      join(head, [name, count, valueCol ? make('span', 'pt-board-total', ctx.format(s.total, format, s.rows)) : null]);
      column.appendChild(head);
      const list = make('ul', 'pt-board-cards');
      s.rows.slice(0, perStage).forEach(function (r) {
        const card = make('li', 'pt-board-card');
        const title = make('span', 'pt-board-name', nameOf(r[nameCol]));
        if (open) linkable(ctx, title, function () { open(r); });
        const top = join(make('div', 'pt-board-top'), [title, valueCol ? make('span', 'pt-board-value', ctx.format(r[valueCol], format, r)) : null]);
        const sub = subCol && nameOf(r[subCol]) !== '–' ? make('div', 'pt-board-sub', String(r[subCol])) : null;
        // Who has it, its status, and how long it has waited: past stuck days, a warning with its sign.
        const age = ageCol ? ctx.toNumber(r[ageCol]) : null;
        let waited = null;
        if (age !== null) {
          const late = age >= stuck;
          waited = make('span', late ? 'chip warn' : 'pt-board-age', ctx.t('board.days', { n: Math.round(age) }));
        }
        const status = statusCol && nameOf(r[statusCol]) !== '–' ? statusTag(String(r[statusCol]), tones.get(String(r[statusCol]))) : null;
        const meta = join(make('div', 'pt-board-meta'), [whoCol && nameOf(r[whoCol]) !== '–' ? make('span', '', String(r[whoCol])) : null, status, waited]);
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
    const scroll = scrollable(ctx, board, titleEl);
    ctx.el.appendChild(scroll.frame);
    scroll.update();
    if (stages.length > shown.length) note(ctx, ctx.t('board.stagesLimited', { n: ctx.format(shown.length, 'int'), total: ctx.format(stages.length, 'int') }));
    truncatedNote(ctx, table, Boolean(valueCol));
  },
});
