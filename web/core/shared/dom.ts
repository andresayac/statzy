let lastId = 0;

/** A number for an id no other element of the page has. */
export function nextId() {
  return ++lastId;
}

/** The component's title, with an id a table can be labelled by. */
export function addTitle(ctx) {
  const text = ctx.attr('title');
  if (!text) return null;
  const h = document.createElement('div');
  h.className = 'pt-component-title';
  h.id = 'pt-title-' + ++lastId;
  h.textContent = text;
  ctx.el.appendChild(h);
  return h;
}

export function reducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

export function empty(ctx, message?) {
  const p = document.createElement('div');
  p.className = 'pt-empty';
  p.textContent = message || ctx.t('data.empty');
  ctx.el.appendChild(p);
}

/**
 * The data source was cut off. Shown rows say how many they are; figures that
 * combine rows (sums, averages, counts) say they are computed from part of the data.
 * The style sheet puts a warning sign before it, so it is never colour alone.
 */
export function truncatedNote(ctx, table, combines?, tag?) {
  if (!table || !table.truncated) return null;
  const p = document.createElement(tag || 'div');
  p.className = 'pt-truncated';
  p.setAttribute('role', 'note');
  p.textContent = ctx.t(combines ? 'data.truncatedTotal' : 'data.truncated', { n: ctx.format(table.rows.length, 'int') });
  if (!tag) ctx.el.appendChild(p);
  return p;
}

// ---- shared by the charts below -------------------------------------------

/** A value as a category name: a dash for an empty one. */
export function nameOf(v) {
  return v === null || v === undefined || v === '' ? '–' : String(v);
}

/** Text for a tooltip, which ECharts reads as HTML: whatever the data says is shown as text. */
export function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The chart in words for a screen reader. */
export function said(chart, text) {
  chart.getDom().setAttribute('aria-label', text);
}

/** A note under a chart (what it leaves out). */
export function note(ctx, text) {
  const p = document.createElement('div');
  p.className = 'pt-chart-note';
  p.textContent = text;
  ctx.el.appendChild(p);
}

// ---- shared by the lists below ---------------------------------------------

/** An element with its class and, when given, its text. */
export function make(tag, className?, text?) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

/** Text only screen readers get. */
export function spoken(text) {
  return make('span', 'pt-sr-only', text);
}

/**
 * Puts parts in an element with a space between them: the layout draws the gap, and the space keeps
 * them apart for whoever copies the text or hears it read.
 */
export function join(parent, parts) {
  parts.forEach(function (part) {
    if (!part) return;
    if (parent.childNodes.length) parent.appendChild(document.createTextNode(' '));
    parent.appendChild(part);
  });
  return parent;
}

/** A whole number an attribute gives, held between two ends. */
export function between(ctx, name, fallback, min, max) {
  return Math.max(min, Math.min(Math.round(ctx.number(name, fallback)), max));
}

/** "Showing {n} of {total}." under a list that leaves rows out. */
export function leftOut(ctx, shown, total) {
  if (total > shown) note(ctx, ctx.t('profile.limited', { n: ctx.format(shown, 'int'), total: ctx.format(total, 'int') }));
}
