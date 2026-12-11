import { define } from '../define';
import { addTitle, empty, join, make, spoken, truncatedNote } from '../shared/dom';
import { fixFormat, mixedCurrencies } from '../shared/format';
import { categoryLabels } from '../shared/rows';

// ---- pt-waterfall ----------------------------------------------------------

const WATERFALL_LIMIT = 30;

define('pt-waterfall', {
  render: function (ctx) {
    const table = ctx.data();
    const xCol = ctx.attr('x');
    const valueCol = ctx.attr('value');
    const opening = ctx.bool('opening', false);
    const downIsGood = ctx.attr('better') === 'down';
    addTitle(ctx);
    const all = table.rows.filter(function (r) { return ctx.toNumber(r[valueCol]) !== null; });
    if (!all.length) return empty(ctx);
    // Amounts in several currencies do not add up to a total.
    const format = fixFormat(ctx, ctx.attr('format'), table.rows);
    if (format === null) return mixedCurrencies(ctx);
    // Past the limit, the rest are one step: the closing total still counts every row.
    const rows = all.length > WATERFALL_LIMIT ? all.slice(0, WATERFALL_LIMIT - 1) : all;
    const rest = all.slice(rows.length);
    const names = categoryLabels(ctx, xCol, rows);
    const steps = [];
    let running = 0;
    rows.forEach(function (r, i) {
      const v = ctx.toNumber(r[valueCol]);
      // With opening, the first row is the total everything starts from; every other row moves it.
      const first = opening && i === 0;
      const to = first ? v : running + v;
      steps.push({ row: r, name: names[i], value: v, from: first ? 0 : running, to: to, total: first });
      running = to;
    });
    if (rest.length) {
      const v = rest.reduce(function (sum, r) { return sum + ctx.toNumber(r[valueCol]); }, 0);
      steps.push({ row: null, name: ctx.t('waterfall.others', { n: ctx.format(rest.length, 'int') }), value: v, from: running, to: running + v, total: false });
      running += v;
    }
    // The closing total is worked out here, from the steps above it.
    steps.push({ row: null, name: ctx.attr('end-label') || ctx.t('waterfall.total'), value: running, from: 0, to: running, total: true });
    let lo = 0;
    let hi = 0;
    steps.forEach(function (s) {
      lo = Math.min(lo, s.from, s.to);
      hi = Math.max(hi, s.from, s.to);
    });
    const at = function (v) { return (hi > lo ? (v - lo) / (hi - lo) : 0) * 100; };
    const list = make('ol', 'pt-waterfall');
    steps.forEach(function (s, i) {
      const li = make('li', 'pt-waterfall-row' + (s.total ? ' is-total' : ''));
      li.appendChild(make('span', 'pt-waterfall-name', s.name));
      const track = make('span', 'pt-waterfall-track');
      track.setAttribute('aria-hidden', 'true');
      if (lo < 0) {
        const zero = make('i', 'pt-waterfall-zero');
        zero.style.left = at(0) + '%';
        track.appendChild(zero);
      }
      const bar = make('i', 'pt-waterfall-bar');
      // A step up is good news unless the page says less is better (costs); its sign says which way it went.
      if (!s.total && s.value !== 0) bar.classList.add(s.value > 0 !== downIsGood ? 'is-good' : 'is-bad');
      bar.style.left = at(Math.min(s.from, s.to)) + '%';
      bar.style.width = Math.abs(at(s.to) - at(s.from)) + '%';
      track.appendChild(bar);
      // A line from where this step ends to where the next one starts.
      if (i < steps.length - 1) {
        const link = make('i', 'pt-waterfall-link');
        link.style.left = at(s.to) + '%';
        track.appendChild(link);
      }
      li.appendChild(track);
      const figure = s.total ? ctx.format(s.value, format, table.rows) : (s.value > 0 ? '+' : '') + ctx.format(s.value, format, s.row ?? table.rows);
      join(li, [make('span', 'pt-waterfall-value', figure)]);
      if (!s.total) {
        const sofar = ctx.t('waterfall.running', { total: ctx.format(s.to, format, table.rows) });
        li.appendChild(spoken(', ' + sofar));
        li.title = sofar;
      }
      if (ctx.mark && s.row) ctx.mark(li, { label: s.name, column: valueCol, row: s.row });
      list.appendChild(li);
    });
    ctx.el.appendChild(list);
    truncatedNote(ctx, table, true);
  },
});
