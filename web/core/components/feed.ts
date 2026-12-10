import { define } from '../define';
import { statusTag, tonesOf } from '../shared/colour';
import { addTitle, between, empty, join, leftOut, make, nameOf, truncatedNote } from '../shared/dom';
import { parseDate } from '../shared/rows';

// ---- pt-feed ---------------------------------------------------------------

const FEED_LIMIT = 10;

define('pt-feed', {
  render: function (ctx) {
    const table = ctx.data();
    const textCol = ctx.attr('text');
    const timeCol = ctx.attr('time');
    const detailCol = ctx.attr('detail');
    const whoCol = ctx.attr('who');
    const statusCol = ctx.attr('status');
    const valueCol = ctx.attr('value');
    const format = ctx.attr('format');
    const tones = tonesOf(ctx);
    addTitle(ctx);
    if (!table.rows.length) return empty(ctx);
    const timeKind = timeCol ? ctx.kind(timeCol) : 'text';
    const dated = timeKind === 'date' || timeKind === 'datetime';
    const items = table.rows.map(function (r, i) {
      const d = dated ? parseDate(r[timeCol]) : null;
      return { row: r, at: d ? d.getTime() : null, i: i };
    });
    const sort = ctx.attr('sort') || 'desc';
    if (dated && sort !== 'none') {
      items.sort(function (a, b) {
        // Rows without a time go last, as they came.
        if (a.at === null || b.at === null) return a.at === null ? (b.at === null ? a.i - b.i : 1) : -1;
        return (sort === 'asc' ? a.at - b.at : b.at - a.at) || a.i - b.i;
      });
    }
    const shown = items.slice(0, between(ctx, 'limit', FEED_LIMIT, 1, 50));
    // Days are named with their year only when the list covers more than one.
    const years = new Set();
    shown.forEach(function (it) { if (it.at !== null) years.add(new Date(it.at).getUTCFullYear()); });
    const dayOptions: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' };
    if (years.size > 1) dayOptions.year = 'numeric';
    const dayFormat = new Intl.DateTimeFormat(ctx.locale, dayOptions);
    const hourFormat = new Intl.DateTimeFormat(ctx.locale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
    const wrap = make('div', 'pt-feed');
    let list = null;
    let lastDay = null;
    shown.forEach(function (it) {
      const r = it.row;
      const day = it.at === null ? '–' : dayFormat.format(new Date(it.at));
      if (!list || (dated && day !== lastDay)) {
        // Each day is a heading, so the list can be crossed day by day.
        if (dated) {
          const heading = make('div', 'pt-feed-day', day);
          heading.setAttribute('role', 'heading');
          heading.setAttribute('aria-level', '4');
          wrap.appendChild(heading);
        }
        list = make('ul', 'pt-feed-list');
        wrap.appendChild(list);
        lastDay = day;
      }
      const status = statusCol ? nameOf(r[statusCol]) : '–';
      const tone = tones.get(status) || '';
      const li = make('li', 'pt-feed-item' + (tone ? ' is-' + tone : ''));
      const mark = make('span', 'pt-feed-mark');
      mark.setAttribute('aria-hidden', 'true');
      const what = nameOf(r[textCol]);
      const line = join(make('div', 'pt-feed-line'), [
        make('span', 'pt-feed-text', what),
        valueCol ? make('span', 'pt-feed-value', ctx.format(r[valueCol], format, r)) : null,
      ]);
      const detail = detailCol && nameOf(r[detailCol]) !== '–' ? make('div', 'pt-feed-detail', String(r[detailCol])) : null;
      // When (the hour, under its day; or the text as it comes), who, and its status.
      let when = null;
      if (dated) {
        if (it.at !== null && timeKind === 'datetime') when = make('time', '', hourFormat.format(new Date(it.at)));
      } else if (timeCol && nameOf(r[timeCol]) !== '–') {
        when = make('span', '', String(r[timeCol]));
      }
      const meta = join(make('div', 'pt-feed-meta'), [
        when,
        whoCol && nameOf(r[whoCol]) !== '–' ? make('span', '', String(r[whoCol])) : null,
        status !== '–' ? statusTag(status, tone) : null,
      ]);
      const body = join(make('div', 'pt-feed-body'), [line, detail, meta.childNodes.length ? meta : null]);
      join(li, [mark, body]);
      if (ctx.mark) ctx.mark(li, { label: what, column: valueCol || textCol, row: r });
      list.appendChild(li);
    });
    ctx.el.appendChild(wrap);
    leftOut(ctx, shown.length, items.length);
    truncatedNote(ctx, table);
  },
});
