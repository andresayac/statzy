import { checkFormat, columnSet, define } from '../define';
import { addTitle, empty, nameOf, note, truncatedNote } from '../shared/dom';
import { pairs } from '../shared/rows';

// ---- pt-profile ------------------------------------------------------------

const PROFILE_LIMIT = 12;

let profileIds = 0;

/** Up to two initials of a name, for the round mark of a profile. */
function initialsOf(name) {
  const words = String(name).trim().split(/\s+/).filter(Boolean);
  const first = words[0] ? Array.from(words[0])[0] : '';
  const second = words.length > 1 ? Array.from(words[words.length - 1])[0] : '';
  return (first + second).toUpperCase() || '·';
}

define('pt-profile', {
  render: function (ctx) {
    const table = ctx.data();
    const nameCol = ctx.attr('name');
    const subCol = ctx.attr('subtitle');
    const fields = ctx.list('fields');
    const headers = ctx.list('headers');
    const known = columnSet(table);
    const formats = Object.create(null);
    // As in tables, a format for a column the data does not have formats nothing.
    pairs(ctx.list('formats')).forEach(function (p) {
      checkFormat(ctx, known, 'formats', p[1]);
      formats[p[0]] = p[1];
    });
    addTitle(ctx);
    if (!table.rows.length) return empty(ctx);
    const limit = ctx.number('limit', PROFILE_LIMIT);
    const shown = table.rows.slice(0, limit);
    const grid = document.createElement('div');
    grid.className = 'pt-profiles';
    shown.forEach(function (r) {
      const name = nameOf(r[nameCol]);
      const card = document.createElement('article');
      card.className = 'pt-profile';
      const head = document.createElement('div');
      head.className = 'pt-profile-head';
      const mark = document.createElement('span');
      mark.className = 'pt-avatar';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = initialsOf(name);
      const who = document.createElement('div');
      who.className = 'pt-profile-who';
      // The name is the card's heading: people move from one card to the next by headings, and the card is named by it.
      const title = document.createElement('div');
      title.className = 'pt-profile-name';
      title.setAttribute('role', 'heading');
      title.setAttribute('aria-level', '3');
      title.id = 'pt-profile-' + ++profileIds;
      title.textContent = name;
      card.setAttribute('aria-labelledby', title.id);
      who.appendChild(title);
      if (subCol && r[subCol] !== null && r[subCol] !== undefined && r[subCol] !== '') {
        const sub = document.createElement('div');
        sub.className = 'pt-profile-sub';
        sub.textContent = String(r[subCol]);
        who.appendChild(sub);
      }
      head.appendChild(mark);
      head.appendChild(who);
      card.appendChild(head);
      if (fields.length) {
        const list = document.createElement('dl');
        list.className = 'pt-profile-fields';
        fields.forEach(function (col, i) {
          const item = document.createElement('div');
          const dt = document.createElement('dt');
          dt.textContent = headers[i] || col;
          const dd = document.createElement('dd');
          dd.textContent = ctx.format(r[col], formats[col], r);
          if (ctx.kind(col) === 'number' || formats[col]) dd.className = 'num';
          if (ctx.mark) ctx.mark(dd, { label: name + ' · ' + (headers[i] || col), column: col, row: r });
          item.appendChild(dt);
          item.appendChild(dd);
          list.appendChild(item);
        });
        card.appendChild(list);
      }
      if (ctx.mark) ctx.mark(card, { label: name, row: r });
      grid.appendChild(card);
    });
    ctx.el.appendChild(grid);
    if (table.rows.length > shown.length) note(ctx, ctx.t('profile.limited', { n: ctx.format(shown.length, 'int'), total: ctx.format(table.rows.length, 'int') }));
    truncatedNote(ctx, table);
  },
});
