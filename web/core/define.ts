import type { ComponentImpl } from '../../src/shared/component-context';
import { COLUMN_ATTRIBUTES } from './column-attributes';

/** The frame's plugin contract: there once the frame has started, before any plugin's script runs. */
const platform = window.platform;

/**
 * What a page asks of a component that only its data can tell (a column gone
 * since the page was saved, a value bound to a filter), or that a text
 * attribute without a syntax holds: said clearly here, and the frame shows it
 * in the component's error box, instead of a blank. Text attributes with a
 * syntax (formats, lights, ratios…) are checked when the page is saved, too.
 */
export function fail(ctx, key, vars?) {
  throw new Error(ctx.t(key, vars));
}

export function columnSet(table) {
  const set = new Set();
  table.columns.forEach(function (c) { set.add(c.name); });
  return set;
}

export function checkColumn(ctx, known, attribute, column) {
  if (!known.has(column)) fail(ctx, 'attr.column', { attribute: attribute, column: column });
}

/** Registers a component whose column attributes are checked against its data before it draws. Without the frame's platform, nothing is. */
export function define(tag: string, impl: ComponentImpl) {
  if (!platform) return;
  const attributes = COLUMN_ATTRIBUTES[tag] || [];
  platform.defineComponent(tag, {
    charts: impl.charts === true,
    render: function (ctx) {
      const table = ctx.data();
      if (table && !table.error && attributes.length) {
        const known = columnSet(table);
        attributes.forEach(function (attribute) {
          ctx.list(attribute).forEach(function (column) { checkColumn(ctx, known, attribute, column); });
        });
      }
      return impl.render(ctx);
    },
  });
}

/** A format the platform knows, whose currency column (money:currency) is in the data. */
export function checkFormat(ctx, known, attribute, format) {
  if (!ctx.isFormat(format)) fail(ctx, 'attr.format', { attribute: attribute, format: format });
  const m = /^money0?\s*:\s*([^:]+)$/.exec(format);
  if (m && !/^[A-Z]+$/.test(m[1].trim())) checkColumn(ctx, known, attribute, m[1].trim().split('.').pop());
}
