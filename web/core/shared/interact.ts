import { checkColumn } from '../define';
import { pairs } from './rows';

/** Makes an element set the page's filters (and open a tab) on click or with the keyboard. */
export function linkable(ctx, el, open) {
  el.classList.add('pt-filter-link');
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.title = ctx.t('link.hint');
  el.addEventListener('click', function (e) {
    e.stopPropagation();
    open();
  });
  el.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  });
}

/** click-filters (filter:column pairs) and click-tab: what a click on a row sets, or null when nothing. */
export function clickOf(ctx, known) {
  const set = pairs(ctx.list('click-filters'));
  const tab = ctx.attr('click-tab') || undefined;
  if ((!set.length && !tab) || !ctx.setFilters) return null;
  set.forEach(function (p) { checkColumn(ctx, known, 'click-filters', p[1]); });
  return function (r) {
    const values = {};
    set.forEach(function (p) { values[p[0]] = r[p[1]]; });
    ctx.setFilters(values, tab);
  };
}

export function drillable(ctx, el, open) {
  el.classList.add('pt-drill');
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.title = ctx.t('drill.hint');
  el.addEventListener('click', function (e) {
    e.stopPropagation();
    open();
  });
  el.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  });
}

/**
 * A table that may be wider than its block, in a box that scrolls sideways.
 * Its first column stays in place (the style sheet), a shade at an edge says
 * more columns lie that way, and while it overflows the box is a named region
 * the keyboard can focus and scroll. update() is called after each drawing.
 */
export function scrollable(ctx, table, titleEl) {
  const frame = document.createElement('div');
  frame.className = 'pt-scroll-frame';
  const box = document.createElement('div');
  box.className = 'pt-scroll';
  box.appendChild(table);
  frame.appendChild(box);
  const update = function () {
    const over = box.scrollWidth > box.clientWidth + 1;
    frame.classList.toggle('pt-can-left', over && box.scrollLeft > 1);
    frame.classList.toggle('pt-can-right', over && box.scrollLeft + box.clientWidth < box.scrollWidth - 1);
    if (over) {
      box.tabIndex = 0;
      box.setAttribute('role', 'region');
      box.setAttribute('aria-label', ctx.t('table.scrolls', { title: titleEl ? titleEl.textContent : ctx.t('table.name') }));
    } else {
      box.removeAttribute('tabindex');
      box.removeAttribute('role');
      box.removeAttribute('aria-label');
    }
  };
  box.addEventListener('scroll', update, { passive: true });
  ctx.onResize(update);
  return { frame: frame, update: update };
}

/**
 * max-height="560": a long table keeps within that height and scrolls inside, its header (and totals)
 * in view. Only with a mouse on a screen at least 768 px wide (the style sheet): on touch a scroller
 * inside the page traps the finger, so there the whole table shows.
 */
export function capHeight(ctx, frame) {
  const max = ctx.number('max-height', 0);
  if (max <= 0) return;
  frame.classList.add('pt-scroll-capped');
  frame.style.setProperty('--pt-max-h', Math.max(160, Math.min(1200, max)) + 'px');
}
