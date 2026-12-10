import { define } from '../define';
import { addTitle, between, empty, join, leftOut, make, nameOf, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';

// ---- pt-diverging ----------------------------------------------------------

const DIVERGING_LIMIT = 12;

define('pt-diverging', {
  render: function (ctx) {
    const table = ctx.data();
    const nameCol = ctx.attr('name');
    const valueCol = ctx.attr('value');
    const downIsGood = ctx.attr('better') === 'down';
    addTitle(ctx);
    const items = [];
    table.rows.forEach(function (r) {
      const v = ctx.toNumber(r[valueCol]);
      if (v !== null) items.push({ row: r, name: nameOf(r[nameCol]), value: v });
    });
    if (!items.length) return empty(ctx);
    const format = fixFormat(ctx, ctx.attr('format'), table.rows);
    if (format === null) return mixedCurrencies(ctx);
    const signed = function (v, rows) { return (v > 0 ? '+' : '') + ctx.format(v, format, rows); };
    const net = items.reduce(function (sum, it) { return sum + it.value; }, 0);
    // The largest changes either way, from the largest gain down to the largest drop.
    const shown = items
      .slice()
      .sort(function (a, b) { return Math.abs(b.value) - Math.abs(a.value); })
      .slice(0, between(ctx, 'limit', DIVERGING_LIMIT, 2, 40));
    if ((ctx.attr('sort') || 'desc') === 'desc') shown.sort(function (a, b) { return b.value - a.value; });
    else shown.sort(function (a, b) { return items.indexOf(a) - items.indexOf(b); });
    const top = shown.reduce(function (m, it) { return Math.max(m, Math.abs(it.value)); }, 0);
    const gain = items.reduce(function (m, it) { return it.value > 0 && (!m || it.value > m.value) ? it : m; }, null);
    const drop = items.reduce(function (m, it) { return it.value < 0 && (!m || it.value < m.value) ? it : m; }, null);
    const head = make('div', 'pt-diverging-head');
    if (ctx.bool('net', true)) {
      join(head, [make('span', 'pt-diverging-net', signed(net, table.rows)), make('span', 'pt-diverging-label', ctx.attr('net-label') || ctx.t('diverging.net'))]);
    }
    const words = [];
    if (gain) words.push(ctx.t('diverging.gain', { name: gain.name, value: signed(gain.value, gain.row) }));
    if (drop) words.push(ctx.t('diverging.drop', { name: drop.name, value: signed(drop.value, drop.row) }));
    if (words.length) join(head, [make('p', 'pt-diverging-says', words.join(' '))]);
    if (head.childNodes.length) ctx.el.appendChild(head);
    const list = make('ul', 'pt-diverging');
    shown.forEach(function (it) {
      const good = it.value !== 0 && it.value > 0 !== downIsGood;
      const track = make('span', 'pt-diverging-track');
      track.setAttribute('aria-hidden', 'true');
      const bar = make('i', it.value === 0 ? '' : good ? 'is-good' : 'is-bad');
      const share = top > 0 ? (Math.abs(it.value) / top) * 50 : 0;
      // From the middle: to the right for a rise, to the left for a fall.
      bar.style.left = (it.value < 0 ? 50 - share : 50) + '%';
      bar.style.width = share + '%';
      track.appendChild(bar);
      const li = join(make('li', 'pt-diverging-row'), [make('span', 'pt-diverging-name', it.name), track, make('span', 'pt-diverging-value' + (it.value === 0 ? '' : good ? ' good' : ' bad'), signed(it.value, it.row))]);
      if (ctx.mark) ctx.mark(li, { label: it.name, column: valueCol, row: it.row });
      list.appendChild(li);
    });
    ctx.el.appendChild(list);
    leftOut(ctx, shown.length, items.length);
    truncatedNote(ctx, table, true);
  },
});
