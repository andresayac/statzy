// Written by scripts/core-manifest.ts from web/core/manifest (pnpm run build:core): change the manifest, not this.

/**
 * The attributes of each component that name columns of its data, as its manifest declares them. The server checks
 * them when a page is saved; a column renamed or dropped in the dataset since then is said here, in the component's
 * place, rather than drawn as a chart with nothing in it. pt-table is left out: it checks its own.
 */
export const COLUMN_ATTRIBUTES: Record<string, string[]> = {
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
  'pt-leaderboard': ['name', 'value', 'subtitle', 'fields', 'compare'],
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
