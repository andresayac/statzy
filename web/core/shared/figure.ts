/** Makes an element open a detail list on click or with the keyboard. */
/** The smallest a figure is written in full; below it, it is written in its short form ($1.2M). */
const FIGURE_FULL_FLOOR = 22;

/** The smallest a figure gets at all. */
const FIGURE_FLOOR = 18;

/**
 * The size at which `number` fits its box, from its style sheet size down to
 * `floor` (or the floor itself when even that is too wide), written in it.
 */
function shrinkToFit(number, floor) {
  number.style.fontSize = '';
  const room = number.clientWidth;
  const size = parseFloat(getComputedStyle(number).fontSize) || 28;
  if (!room || number.scrollWidth <= room) return size;
  const fitted = Math.max(floor, Math.floor((size * room) / number.scrollWidth));
  number.style.fontSize = fitted + 'px';
  return fitted;
}

/**
 * The figures in a row of cards (class="kpis") at one size, the smallest any
 * of them needs, so the row reads evenly.
 */
function evenRow(number) {
  const row = number.closest('.kpis');
  if (!row) return;
  const figures = Array.prototype.slice.call(row.querySelectorAll('.kpi-value[data-fit]'));
  const smallest = Math.min.apply(null, figures.map(function (f) { return Number(f.getAttribute('data-fit')); }));
  figures.forEach(function (f) { f.style.fontSize = smallest + 'px'; });
}

/**
 * A figure as large as its card lets it be: at the page's size when it fits;
 * else smaller, down to FIGURE_FULL_FLOOR; else in its short form ($1.2M),
 * down to FIGURE_FLOOR. Never on two lines, never over the next card, and in a
 * row of cards at the size of the row. Shortened, the exact value stays in its
 * title and is what screen readers hear. Measured again when the card's width
 * changes.
 */
export function fitFigure(ctx, number, value, format, rows) {
  const full = ctx.format(value, format, rows);
  const hint = number.title;
  const fit = function () {
    number.textContent = full;
    number.title = hint;
    let size = shrinkToFit(number, FIGURE_FULL_FLOOR);
    const short = number.scrollWidth > number.clientWidth && Boolean(ctx.compact);
    if (short) {
      const shown = document.createElement('span');
      shown.setAttribute('aria-hidden', 'true');
      shown.textContent = ctx.compact(value, format, rows);
      const spoken = document.createElement('span');
      spoken.className = 'pt-sr-only';
      spoken.textContent = full;
      number.textContent = '';
      number.appendChild(shown);
      number.appendChild(spoken);
      size = shrinkToFit(number, FIGURE_FLOOR);
    }
    if (short || number.style.fontSize) number.title = hint ? full + ' · ' + hint : full;
    number.setAttribute('data-fit', String(size));
    evenRow(number);
  };
  fit();
  ctx.onResize(fit);
}
