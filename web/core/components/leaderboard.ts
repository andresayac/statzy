import { checkColumn, checkFormat, columnSet, define } from '../define';
import { delta } from '../shared/compare';
import { addTitle, between, empty, join, leftOut, make, nameOf, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';
import { clickOf, drillable, linkable } from '../shared/interact';
import { pairs } from '../shared/rows';

// ---- pt-leaderboard --------------------------------------------------------

/** Rows a ranking shows unless the page says, and at most once it is opened. */
const LEADER_LIMIT = 10;

const LEADER_CAP = 100;

define('pt-leaderboard', {
  render: function (ctx) {
    const table = ctx.data();
    const nameCol = ctx.attr('name');
    const valueCol = ctx.attr('value');
    // subtitle="instance, site, verdict": a few words beside the name, from one or more columns.
    const subCols = ctx.list('subtitle');
    const compareCol = ctx.attr('compare');
    const better = ctx.attr('better') || 'none';
    const sort = ctx.attr('sort') || 'desc';
    const known = columnSet(table);
    // fields: more figures of each row, under its bar, with their labels and formats.
    const fields = ctx.list('fields');
    const fieldHeaders = ctx.list('headers');
    const fieldFormats = Object.create(null);
    pairs(ctx.list('formats')).forEach(function (p) {
      checkFormat(ctx, known, 'formats', p[1]);
      fieldFormats[p[0]] = p[1];
    });
    // drill: a click on a name opens the page's detail list, its inputs taken from the row (drill-row).
    const drillName = ctx.attr('drill');
    const drillRow = pairs(ctx.list('drill-row'));
    drillRow.forEach(function (p) { checkColumn(ctx, known, 'drill-row', p[1]); });
    const open = clickOf(ctx, known);
    /** The name as a way in: to its detail list, or to the filters it sets. */
    const wayIn = function (el, it) {
      if (drillName) {
        drillable(ctx, el, function () {
          const inputs = {};
          drillRow.forEach(function (p) { inputs[p[0]] = it.row[p[1]]; });
          ctx.drill(drillName, inputs, it.name);
        });
      } else if (open) {
        linkable(ctx, el, function () { open(it.row); });
      }
    };
    const subtitleOf = function (r) {
      const words = subCols.map(function (c) { return nameOf(r[c]); }).filter(function (w) { return w !== '–'; });
      return words.length ? make('span', 'pt-leader-sub', words.join(' · ')) : null;
    };
    const factsOf = function (r) {
      if (!fields.length) return null;
      const facts = make('div', 'pt-leader-facts');
      fields.forEach(function (col, k) {
        join(facts, [join(make('span', 'pt-leader-fact'), [make('span', 'pt-leader-fact-label', fieldHeaders[k] || col), make('span', 'pt-leader-fact-value', ctx.format(r[col], fieldFormats[col], r))])]);
      });
      return facts;
    };
    addTitle(ctx);
    const items = [];
    table.rows.forEach(function (r) {
      const v = ctx.toNumber(r[valueCol]);
      if (v !== null) items.push({ row: r, name: nameOf(r[nameCol]), value: v, previous: compareCol ? ctx.toNumber(r[compareCol]) : null });
    });
    if (!items.length) return empty(ctx);
    // Amounts in several currencies cannot be ranked against each other.
    const format = fixFormat(ctx, ctx.attr('format'), table.rows);
    if (format === null) return mixedCurrencies(ctx);
    const order = function (key) {
      return function (a, b) { return sort === 'asc' ? a[key] - b[key] : b[key] - a[key]; };
    };
    if (sort !== 'none') items.sort(order('value'));
    // With rank-change, where each stood by the value it had before: how many places it moved since.
    const places = ctx.bool('rank-change', false) && Boolean(compareCol) && sort !== 'none';
    if (places) {
      items
        .filter(function (it) { return it.previous !== null; })
        .sort(order('previous'))
        .forEach(function (it, i) { it.was = i + 1; });
    }
    const total = items.reduce(function (sum, it) { return sum + it.value; }, 0);
    // A share of the total only means something when no value takes from it.
    const shares = ctx.bool('share', false) && total > 0 && items.every(function (it) { return it.value >= 0; });
    const top = items.reduce(function (m, it) { return Math.max(m, Math.abs(it.value)); }, 0);
    // Whether moving up the list is good news: it is when the list starts with the best.
    const upIsGood = better === 'none' ? null : (better === 'up') === (sort === 'desc');

    /** How many places an item moved: an arrow and a number, and the same in words for screen readers. */
    const moved = function (it, now) {
      const span = make('span', 'pt-delta flat');
      if (it.was === undefined) {
        span.textContent = ctx.t('leader.new');
        return span;
      }
      const n = it.was - now;
      const tone = n && upIsGood !== null ? ((n > 0) === upIsGood ? 'good' : 'bad') : 'flat';
      span.className = 'pt-delta ' + tone;
      span.textContent = (n > 0 ? '▲ ' + n : n < 0 ? '▼ ' + -n : '–') + (tone === 'good' ? ' ✓' : tone === 'bad' ? ' ⚠︎' : '');
      const words = n > 0 ? ctx.t('leader.up', { n: n }) : n < 0 ? ctx.t('leader.down', { n: -n }) : ctx.t('leader.same');
      span.setAttribute('role', 'img');
      span.setAttribute('aria-label', words);
      span.title = words;
      return span;
    };

    const row = function (it, i) {
      const li = make('li', 'pt-leader-row');
      // The list numbers its items for screen readers already.
      const rank = make('span', 'pt-leader-rank', ctx.format(i + 1, 'int'));
      rank.setAttribute('aria-hidden', 'true');
      const main = make('div', 'pt-leader-main');
      const line = make('div', 'pt-leader-line');
      const who = make('span', 'pt-leader-who');
      const name = make('span', 'pt-leader-name', it.name);
      join(who, [name, subtitleOf(it.row)]);
      wayIn(name, it);
      const figures = make('span', 'pt-leader-figures');
      join(figures, [
        places ? moved(it, i + 1) : compareCol ? delta(ctx, it.value, it.previous, better, format, [it.row], undefined, ctx.attr('change')) : null,
        make('span', 'pt-leader-value', ctx.format(it.value, format, it.row)),
        shares ? make('span', 'pt-leader-share', ctx.format(it.value / total, 'ratio')) : null,
      ]);
      join(line, [who, figures]);
      // The bar is the value against the first of the list: the number beside it says the same.
      const track = make('div', 'pt-leader-track' + (it.value < 0 ? ' neg' : ''));
      track.setAttribute('aria-hidden', 'true');
      const bar = make('span');
      bar.style.width = (top > 0 ? (Math.abs(it.value) / top) * 100 : 0) + '%';
      track.appendChild(bar);
      main.appendChild(line);
      main.appendChild(track);
      const facts = factsOf(it.row);
      if (facts) main.appendChild(facts);
      join(li, [rank, main]);
      if (ctx.mark) ctx.mark(li, { label: it.name, column: valueCol, row: it.row });
      return li;
    };

    // shape="podium": the first three on steps as tall as their values (second, first, third), the rest listed under them.
    const podium = ctx.attr('shape') === 'podium' && sort !== 'none' && items.length >= 3 && items.slice(0, 3).every(function (it) { return it.value > 0; });
    const offset = podium ? 3 : 0;
    if (podium) {
      const steps = make('ol', 'pt-podium');
      items.slice(0, 3).forEach(function (it, i) {
        const step = make('li', 'pt-podium-place is-' + (i + 1));
        const block = make('span', 'pt-podium-step', ctx.format(i + 1, 'int'));
        block.setAttribute('aria-hidden', 'true');
        // The steps keep a floor, so the third is a step even when it is far behind.
        block.style.height = Math.round(36 + (Math.abs(it.value) / top) * 64) + 'px';
        const name = make('span', 'pt-podium-name', it.name);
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
    const list = make('ol', 'pt-leader');
    // The list goes on from the podium's places, for screen readers too.
    if (offset) list.start = offset + 1;
    const draw = function (n) {
      list.textContent = '';
      items.slice(offset, n).forEach(function (it, i) { list.appendChild(row(it, i + offset)); });
    };
    const first = Math.min(items.length, between(ctx, 'limit', LEADER_LIMIT, 1, LEADER_CAP));
    const all = Math.min(items.length, LEADER_CAP);
    draw(first);
    if (list.childNodes.length || all > first) ctx.el.appendChild(list);
    if (all > first) {
      // The rest of the list is one click away, and back.
      const more = make('button', 'pt-link');
      more.type = 'button';
      let opened = false;
      const label = function () {
        more.textContent = opened ? ctx.t('leader.less') : ctx.t('leader.all', { n: ctx.format(all, 'int') });
        more.setAttribute('aria-expanded', String(opened));
      };
      more.addEventListener('click', function () {
        opened = !opened;
        draw(opened ? all : first);
        label();
      });
      label();
      const foot = make('div', 'pt-leader-more');
      foot.appendChild(more);
      ctx.el.appendChild(foot);
    }
    leftOut(ctx, all, items.length);
    truncatedNote(ctx, table, shares);
  },
});
