import type { ComponentImpl } from '../../src/shared/component-context';

/** The frame's plugin contract: there once the frame has started, before any plugin's script runs. */
const platform = window.platform;

/**
 * Text attributes (formats, choices, ratios, compare…) are only checked for
 * length before saving: a wrong column or format there is said clearly here,
 * and the frame shows it in the component's error box, instead of a blank.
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

/**
 * The attributes of each component that name columns of its data, as plugin.json
 * declares them (a test keeps the two alike). The server checks them when a page is
 * saved; a column renamed or dropped in the dataset since then is said here, in the
 * component's place, rather than drawn as a chart with nothing in it. pt-table is
 * left out: its columns may name ratios it computes, and it checks its own.
 */
const COLUMN_ATTRIBUTES = {
  'pt-kpi': ['value', 'compare', 'compare-value'],
  'pt-bar-chart': ['x', 'y'],
  'pt-line-chart': ['x', 'y', 'series', 'dashed'],
  'pt-tree': ['levels', 'value'],
  'pt-combo-chart': ['x', 'bars', 'lines'],
  'pt-sparkline': ['x', 'y'],
  'pt-progress': ['value', 'goal', 'by'],
  'pt-pivot': ['rows', 'columns', 'value'],
  'pt-treemap': ['group', 'value', 'parent'],
  'pt-sankey': ['from', 'to', 'value'],
  'pt-scatter': ['x', 'y', 'label', 'series', 'size'],
  'pt-histogram': ['value'],
  'pt-heatmap': ['x', 'y', 'value'],
  'pt-calendar': ['date', 'value'],
  'pt-timeline': ['person', 'start', 'end', 'label', 'status', 'progress'],
  'pt-profile': ['name', 'subtitle', 'fields'],
  'pt-leaderboard': ['name', 'value', 'subtitle', 'compare', 'fields'],
  'pt-breakdown': ['group', 'value'],
  'pt-dumbbell': ['name', 'from', 'to'],
  'pt-waterfall': ['x', 'value'],
  'pt-feed': ['text', 'time', 'detail', 'who', 'status', 'value'],
  'pt-status': ['name', 'date', 'status'],
  'pt-cohort': ['cohort', 'period', 'value'],
  'pt-boxplot': ['value', 'group'],
  'pt-pace': ['x', 'value', 'goal'],
  'pt-board': ['stage', 'name', 'subtitle', 'value', 'who', 'status', 'age'],
  'pt-metric-list': ['metric', 'value', 'x', 'previous'],
  'pt-diverging': ['name', 'value'],
  'pt-abtest': ['variant', 'visitors', 'conversions', 'mean', 'sd'],
  'pt-month': ['date', 'text', 'end', 'status'],
};

/** Registers a component whose column attributes are checked against its data before it draws. Without the frame's platform, nothing is. */
export function define(tag: string, impl: ComponentImpl) {
  if (!platform) return;
  const attributes = COLUMN_ATTRIBUTES[tag] || [];
  platform.defineComponent(tag, {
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
