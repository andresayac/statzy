import { define } from '../define';
import { statusTag, tonesOf } from '../shared/colour';
import { addTitle, between, empty, join, leftOut, make, nameOf, spoken, truncatedNote } from '../shared/dom';
import { DAY_MS, parseDate } from '../shared/rows';

// ---- pt-status -------------------------------------------------------------

const STATUS_DAYS = 30;

const STATUS_LIMIT = 12;

define('pt-status', {
  render: function (ctx) {
    const table = ctx.data();
    const nameCol = ctx.attr('name');
    const dateCol = ctx.attr('date');
    const statusCol = ctx.attr('status');
    const tones = tonesOf(ctx);
    addTitle(ctx);
    // One status per item and day: the last row of a day is the one that counts.
    const byName = new Map();
    const names = [];
    let last = -Infinity;
    table.rows.forEach(function (r) {
      const d = parseDate(r[dateCol]);
      if (!d) return;
      const day = Math.floor(d.getTime() / DAY_MS);
      const name = nameOf(r[nameCol]);
      let days = byName.get(name);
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
    const span = between(ctx, 'days', STATUS_DAYS, 7, 90);
    const first = last - span + 1;
    const shown = names.slice(0, between(ctx, 'limit', STATUS_LIMIT, 1, 40));
    const dayFormat = new Intl.DateTimeFormat(ctx.locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const dayText = function (day) { return dayFormat.format(new Date(day * DAY_MS)); };
    const goodOnes = [];
    tones.forEach(function (tone, status) { if (tone === 'good') goodOnes.push(status); });
    const seen = new Set();
    const list = make('ul', 'pt-status');
    shown.forEach(function (name) {
      const days = byName.get(name);
      // Its status now is the one of its latest day.
      let latest = null;
      days.forEach(function (v, day) { if (!latest || day > latest.day) latest = { day: day, status: v.status, row: v.row }; });
      const strip = make('span', 'pt-status-strip');
      const counts = new Map();
      let withData = 0;
      let good = 0;
      for (let day = first; day <= last; day++) {
        const v = days.get(day);
        const cell = make('i', v ? 'is-' + (tones.get(v.status) || 'plain') : 'is-none');
        cell.title = dayText(day) + ': ' + (v ? v.status : ctx.t('status.none'));
        strip.appendChild(cell);
        if (!v) continue;
        counts.set(v.status, (counts.get(v.status) || 0) + 1);
        seen.add(v.status);
        withData++;
        if (tones.get(v.status) === 'good') good++;
      }
      // The strip is one image: how many days of each status, the most frequent first.
      const summary = Array.from(counts)
        .sort(function (a, b) { return b[1] - a[1]; })
        .map(function (e) { return ctx.format(e[1], 'int') + ' ' + e[0]; })
        .join(', ');
      strip.setAttribute('role', 'img');
      strip.setAttribute('aria-label', ctx.t('status.strip', { n: span, from: dayText(first), to: dayText(last), list: summary || ctx.t('status.none') }));
      // The share of its days with data that went well, when the page says which statuses are good.
      let share = null;
      if (goodOnes.length && withData) {
        share = make('span', 'pt-status-share', ctx.format(good / withData, 'ratio'));
        share.title = ctx.t('status.share', { statuses: goodOnes.join(', ') });
        share.appendChild(spoken(' ' + share.title));
      }
      const li = join(make('li', 'pt-status-row'), [make('span', 'pt-status-name', name), statusTag(latest.status, tones.get(latest.status)), strip, share]);
      if (ctx.mark) ctx.mark(li, { label: name, column: statusCol, row: latest.row });
      list.appendChild(li);
    });
    ctx.el.appendChild(list);
    // What each height and colour of the strip is: the statuses of the page in its order, then the others.
    const named = Array.from(tones.keys()).filter(function (s) { return seen.has(s); });
    seen.forEach(function (s) { if (!tones.has(s)) named.push(s); });
    const key = make('div', 'pt-status-key');
    key.setAttribute('aria-hidden', 'true');
    named.forEach(function (s) {
      const item = make('span');
      item.appendChild(make('i', 'is-' + (tones.get(s) || 'plain')));
      item.appendChild(document.createTextNode(s));
      join(key, [item]);
    });
    if (named.length) ctx.el.appendChild(key);
    leftOut(ctx, shown.length, names.length);
    truncatedNote(ctx, table);
  },
});
