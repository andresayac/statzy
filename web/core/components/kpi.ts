import { define } from '../define';
import { delta } from '../shared/compare';
import { truncatedNote } from '../shared/dom';
import { fitFigure } from '../shared/figure';
import { currenciesOf } from '../shared/format';
import { drillable } from '../shared/interact';
import { pairs } from '../shared/rows';

/**
 * Under a figure's change, what it is compared with, for touch screens (a mouse reads it in the change's
 * title; screen readers in its label, so this line is not read twice).
 */
function comparedWith(ctx, change) {
  const was = document.createElement('span');
  was.className = 'pt-delta-was';
  was.setAttribute('aria-hidden', 'true');
  // The line above already says what it is compared with: this one gives the value.
  was.textContent = ctx.t('delta.was', { value: change.dataset.was });
  return was;
}

// ---- pt-kpi -------------------------------------------------------------

define('pt-kpi', {
  render: function (ctx) {
    const table = ctx.data();
    const column = ctx.attr('value');
    const agg = ctx.attr('aggregate') || 'first';
    const value = table ? ctx.aggregate(table.rows.map(function (r) { return r[column]; }), agg) : null;
    // The rows the figure covers: their currency, when the format reads it from a column.
    const covered = !table ? [] : agg === 'first' ? table.rows.slice(0, 1) : agg === 'last' ? table.rows.slice(-1) : table.rows;
    const card = document.createElement('div');
    card.className = 'kpi';
    const label = document.createElement('span');
    label.className = 'kpi-label';
    label.textContent = ctx.attr('label') || '';
    const number = document.createElement('span');
    const tone = ctx.attr('tone');
    number.className = 'kpi-value' + (tone === 'good' || tone === 'bad' || tone === 'warn' ? ' ' + tone : '');
    number.textContent = ctx.format(value, ctx.attr('format'), covered);
    // The tone is a colour and a sign (the style sheet's); screen readers hear it as a word after the label.
    if (tone === 'warn' || tone === 'bad' || tone === 'good') {
      const toneWord = document.createElement('span');
      toneWord.className = 'pt-sr-only';
      toneWord.textContent = ', ' + ctx.t('light.' + tone);
      label.appendChild(toneWord);
    }
    // With no rows, a dash alone would read as a broken card: it says why.
    const none = table && !table.rows.length;
    card.appendChild(label);
    card.appendChild(number);
    const drill = ctx.attr('drill');
    if (drill) {
      const set = Object.create(null);
      pairs(ctx.list('drill-set')).forEach(function (p) { set[p[0]] = p[1]; });
      drillable(ctx, number, function () { ctx.drill(drill, set, ctx.attr('label') || ''); });
    }
    const compareCol = ctx.attr('compare');
    const compareFormat = ctx.attr('compare-format') || ctx.attr('format');
    // A change between amounts that add up several currencies means nothing: none is shown.
    const mixed = currenciesOf(ctx, ctx.attr('format'), covered).length > 1 || currenciesOf(ctx, compareFormat, covered).length > 1;
    if (compareCol && table && !mixed) {
      const previous = ctx.aggregate(table.rows.map(function (r) { return r[compareCol]; }), agg);
      const cmpCol = ctx.attr('compare-value');
      const current = cmpCol ? ctx.aggregate(table.rows.map(function (r) { return r[cmpCol]; }), agg) : value;
      const d = delta(ctx, current, previous, ctx.attr('better') || 'none', compareFormat, covered, undefined, ctx.attr('change'));
      if (d) {
        const line = document.createElement('span');
        line.className = 'kpi-compare';
        line.appendChild(d);
        const vs = document.createElement('span');
        vs.textContent = ' ' + ctx.t('kpi.previous');
        // The change already says it in words.
        vs.setAttribute('aria-hidden', 'true');
        line.appendChild(vs);
        card.appendChild(line);
        card.appendChild(comparedWith(ctx, d));
      }
    }
    const noteText = ctx.attr('note');
    if (noteText) {
      const note = document.createElement('span');
      note.className = 'kpi-note';
      note.textContent = noteText;
      card.appendChild(note);
    }
    if (none) {
      const why = document.createElement('span');
      why.className = 'kpi-note';
      why.textContent = ctx.t('data.empty');
      card.appendChild(why);
    }
    // A sum (or average, count…) over a cut-off data source is not the whole figure.
    if (agg !== 'first') {
      const cut = truncatedNote(ctx, table, true, 'span');
      if (cut) card.appendChild(cut);
    }
    ctx.el.appendChild(card);
    fitFigure(ctx, number, value, ctx.attr('format'), covered);
  },
});
