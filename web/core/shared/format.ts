/** A money format may read each row's currency; older frames only know plain formats. */
export function fixFormat(ctx, format, rows) {
  return ctx.resolveFormat ? ctx.resolveFormat(format, rows) : format;
}

export function currenciesOf(ctx, format, rows) {
  return ctx.currencies ? ctx.currencies(format, rows) : [];
}

/** Amounts in several currencies are never drawn on one scale: said as information, not as a failure. */
export function mixedCurrencies(ctx) {
  const box = document.createElement('div');
  box.className = 'pt-notice';
  box.setAttribute('role', 'note');
  box.textContent = ctx.t('money.mixedChart');
  ctx.el.appendChild(box);
}

/**
 * Axis labels: short ($15K, 1.2M), so the ticks keep even gaps instead of some being dropped for
 * room; percentages as the chosen format.
 */
export function axisFormat(ctx, format) {
  // Percentages and durations as the chosen format: a duration's axis reads 01:30:00, not 5.4K.
  if (/^(pct|ratio|hms)(:|$)/.test(format || '')) return function (v) { return ctx.format(v, format); };
  const money = /^(money0?|eur0?|usd)(:|$)/.test(format || '');
  if (money && ctx.compact) return function (v) { return ctx.compact(v, format); };
  const axis = money ? (format || '').replace(/^money(?=:|$)/, 'money0').replace(/^eur$/, 'eur0') : 'compact';
  return function (v) { return ctx.format(v, axis); };
}
