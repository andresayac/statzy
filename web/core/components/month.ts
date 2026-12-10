import { define, fail } from '../define';
import { statusTag, tonesOf } from '../shared/colour';
import { addTitle, empty, join, make, nameOf, truncatedNote } from '../shared/dom';
import { DAY_MS, parseDate } from '../shared/rows';

// ---- pt-month --------------------------------------------------------------

/** Events a day shows in the grid; the rest are counted, and listed when the day is picked. */
const MONTH_CHIPS = 3;

/** Days an event spanning several is shown on at most. */
const MONTH_SPAN = 31;

/** The first day of the week where the page's language is spoken, as getUTCDay counts: 0 Sunday … 6 Saturday. */
function weekStartOf(locale) {
  try {
    // getWeekInfo (and weekInfo before it) is newer than the types this is checked with.
    const l = new Intl.Locale(locale) as any;
    const info = typeof l.getWeekInfo === 'function' ? l.getWeekInfo() : l.weekInfo;
    if (info && info.firstDay) return info.firstDay % 7;
  } catch (e) {
    // A language the browser does not know: Monday.
  }
  return 1;
}

define('pt-month', {
  render: function (ctx) {
    const table = ctx.data();
    const dateCol = ctx.attr('date');
    const endCol = ctx.attr('end');
    const textCol = ctx.attr('text');
    const statusCol = ctx.attr('status');
    const tones = tonesOf(ctx);
    addTitle(ctx);
    // Each event on every day it covers.
    const withTime = ctx.kind(dateCol) === 'datetime';
    const hourFormat = new Intl.DateTimeFormat(ctx.locale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
    const byDay = new Map();
    let first = Infinity;
    let last = -Infinity;
    table.rows.forEach(function (r) {
      const s = parseDate(r[dateCol]);
      if (!s) return;
      const e = endCol ? parseDate(r[endCol]) : null;
      const from = Math.floor(s.getTime() / DAY_MS);
      const to = Math.min(e ? Math.max(from, Math.floor(e.getTime() / DAY_MS)) : from, from + MONTH_SPAN - 1);
      const status = statusCol ? nameOf(r[statusCol]) : '';
      const event = {
        row: r,
        text: nameOf(r[textCol]),
        time: withTime && (s.getUTCHours() || s.getUTCMinutes()) ? hourFormat.format(s) : '',
        status: status === '–' ? '' : status,
        tone: tones.get(status) || '',
        days: to - from + 1,
      };
      for (let day = from; day <= to; day++) {
        if (!byDay.has(day)) byDay.set(day, []);
        byDay.get(day).push(event);
      }
      first = Math.min(first, from);
      last = Math.max(last, to);
    });
    if (!byDay.size) return empty(ctx);
    const monthOf = function (day) {
      const d = new Date(day * DAY_MS);
      return d.getUTCFullYear() * 12 + d.getUTCMonth();
    };
    // The month shown: the page's (month="2026-12", or a date from a filter), or the first with events.
    const askedText = (ctx.attr('month') || '').trim();
    const asked = askedText ? parseDate(/^\d{4}-\d{2}$/.test(askedText) ? askedText + '-01' : askedText) : null;
    if (askedText && !asked) fail(ctx, 'month.month', { value: askedText });
    let shown = asked ? asked.getUTCFullYear() * 12 + asked.getUTCMonth() : monthOf(first);
    const lowest = Math.min(shown, monthOf(first));
    const highest = Math.max(shown, monthOf(last));
    let selected = null;
    const weekStart = weekStartOf(ctx.locale);
    const monthName = new Intl.DateTimeFormat(ctx.locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const weekdayName = new Intl.DateTimeFormat(ctx.locale, { weekday: 'short', timeZone: 'UTC' });
    const dayName = new Intl.DateTimeFormat(ctx.locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
    const capital = function (s) { return s.charAt(0).toLocaleUpperCase(ctx.locale) + s.slice(1); };
    const dayText = function (day) { return capital(dayName.format(new Date(day * DAY_MS))); };

    const wrap = make('div', 'pt-month');
    const head = make('div', 'pt-month-head');
    const button = function (label, text) {
      const b = make('button', 'pt-month-step', text);
      b.type = 'button';
      b.setAttribute('aria-label', label);
      return b;
    };
    const prev = button(ctx.t('month.previous'), '‹');
    const next = button(ctx.t('month.next'), '›');
    const name = make('span', 'pt-month-name');
    name.setAttribute('aria-live', 'polite');
    join(head, [prev, name, next]);
    const grid = make('table', 'pt-month-grid');
    const detail = make('div', 'pt-month-detail');
    wrap.appendChild(head);
    wrap.appendChild(grid);
    wrap.appendChild(detail);
    ctx.el.appendChild(wrap);

    const eventLine = function (event, tag) {
      const item = make(tag, 'pt-month-event' + (event.tone ? ' is-' + event.tone : ''));
      join(item, [event.time ? make('time', 'pt-month-time', event.time) : null, make('span', 'pt-month-text', event.text)]);
      if (ctx.mark) ctx.mark(item, { label: event.text, column: textCol, row: event.row });
      return item;
    };
    /** The events of the day picked, listed in full under the grid. */
    const showDay = function () {
      detail.textContent = '';
      const heading = make('div', 'pt-month-day-name', dayText(selected));
      heading.setAttribute('role', 'heading');
      heading.setAttribute('aria-level', '4');
      detail.appendChild(heading);
      const list = byDay.get(selected) || [];
      if (!list.length) {
        detail.appendChild(make('p', 'pt-month-none', ctx.t('month.none')));
        return;
      }
      const ul = make('ul', 'pt-month-list');
      list.forEach(function (event) {
        const li = eventLine(event, 'li');
        join(li, [event.status ? statusTag(event.status, event.tone) : null]);
        ul.appendChild(li);
      });
      detail.appendChild(ul);
    };
    let cells = new Map();
    const pick = function (day, focus) {
      if (selected !== null && cells.has(selected)) {
        cells.get(selected).tabIndex = -1;
        cells.get(selected).setAttribute('aria-pressed', 'false');
        cells.get(selected).parentElement.classList.remove('is-picked');
      }
      selected = day;
      const cell = cells.get(day);
      cell.tabIndex = 0;
      cell.setAttribute('aria-pressed', 'true');
      cell.parentElement.classList.add('is-picked');
      if (focus) cell.focus();
      showDay();
    };
    const draw = function () {
      const y = Math.floor(shown / 12);
      const m = shown % 12;
      const start = Date.UTC(y, m, 1) / DAY_MS;
      const end = Date.UTC(y, m + 1, 1) / DAY_MS - 1;
      name.textContent = capital(monthName.format(new Date(start * DAY_MS)));
      prev.disabled = shown <= lowest;
      next.disabled = shown >= highest;
      grid.textContent = '';
      cells = new Map();
      const caption = make('caption', 'pt-sr-only', name.textContent);
      grid.appendChild(caption);
      // The weekdays, from the one the week starts on where the page's language is spoken.
      const lead = (new Date(start * DAY_MS).getUTCDay() - weekStart + 7) % 7;
      const thead = make('thead');
      const headRow = make('tr');
      for (let w = 0; w < 7; w++) {
        const th = make('th', '', capital(weekdayName.format(new Date((start - lead + w) * DAY_MS))));
        th.setAttribute('scope', 'col');
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      grid.appendChild(thead);
      const tbody = make('tbody');
      let tr = null;
      for (let day = start - lead; day <= end || (day - start + lead) % 7 !== 0; day++) {
        if ((day - start + lead) % 7 === 0) {
          tr = make('tr');
          tbody.appendChild(tr);
        }
        const td = make('td');
        tr.appendChild(td);
        // Days of the months around it fill the weeks, without their events.
        if (day < start || day > end) {
          td.className = 'is-outside';
          continue;
        }
        const events = byDay.get(day) || [];
        // The button is the day's number, named in full for screen readers; its events sit beside it in the
        // cell (the list under the grid reads them out), and a click anywhere in the cell picks the day.
        if (events.length) td.className = 'has-events';
        const cell = make('button', 'pt-month-day', String(day - start + 1));
        cell.type = 'button';
        cell.tabIndex = -1;
        cell.setAttribute('aria-pressed', 'false');
        cell.setAttribute('aria-label', dayText(day) + ': ' + (events.length ? ctx.t('month.events', { n: events.length }) : ctx.t('month.none')));
        td.appendChild(cell);
        if (events.length) {
          const chips = make('span', 'pt-month-chips');
          chips.setAttribute('aria-hidden', 'true');
          events.slice(0, MONTH_CHIPS).forEach(function (event) { chips.appendChild(eventLine(event, 'span')); });
          if (events.length > MONTH_CHIPS) chips.appendChild(make('span', 'pt-month-more', ctx.t('board.more', { n: ctx.format(events.length - MONTH_CHIPS, 'int') })));
          // Where there is no room for names, a dot per event (up to three).
          const dots = make('span', 'pt-month-dots');
          dots.setAttribute('aria-hidden', 'true');
          for (let k = 0; k < Math.min(3, events.length); k++) dots.appendChild(make('i', events[k].tone ? 'is-' + events[k].tone : ''));
          td.appendChild(chips);
          td.appendChild(dots);
        }
        (function (d) {
          td.addEventListener('click', function () { pick(d, false); });
        })(day);
        cells.set(day, cell);
      }
      grid.appendChild(tbody);
      // The day picked stays when it is in this month; else the first day with events, or the 1st.
      let keep = selected !== null && selected >= start && selected <= end ? selected : null;
      if (keep === null) {
        for (let d = start; d <= end; d++) {
          if (byDay.has(d)) {
            keep = d;
            break;
          }
        }
      }
      selected = null;
      pick(keep === null ? start : keep, false);
    };
    // Arrow keys move day by day and week by week, as in any calendar; Home and End go to the month's ends.
    grid.addEventListener('keydown', function (e) {
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      const days = Array.from(cells.keys());
      const target = step ? selected + step : e.key === 'Home' ? days[0] : e.key === 'End' ? days[days.length - 1] : null;
      if (target === null || target === undefined) return;
      e.preventDefault();
      if (cells.has(target)) pick(target, true);
    });
    prev.addEventListener('click', function () {
      if (shown <= lowest) return;
      shown--;
      draw();
    });
    next.addEventListener('click', function () {
      if (shown >= highest) return;
      shown++;
      draw();
    });
    draw();
    truncatedNote(ctx, table);
  },
});
