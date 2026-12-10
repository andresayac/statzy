import { dataAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const histogram: ComponentManifest = {
  tag: 'pt-histogram',
  title: 'Histogram',
  description: 'How values are spread: rows counted in ranges of equal width (order amounts, days to close, call minutes). One row per item, not aggregated. marks draws lines at the median, the mean or percentiles; limit marks the ranges past a threshold and says their share.',
  attributes: {
    data: dataAttr('one row per item'),
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Numeric column whose values are counted.',
    },
    bins: {
      type: 'number',
      min: 2,
      max: 60,
      description: 'How many ranges, about (they get round widths). Default: by the number of rows, 5 to 30.',
    },
    format: {
      type: 'format',
      description: 'How to show the ends of each range.',
    },
    label: {
      type: 'string',
      description: 'Name of what is counted, under the axis. Default: the column.',
    },
    title: titleAttr('chart'),
    height: heightAttr({ min: 160, max: 800, default: 280 }),
    marks: {
      type: 'string',
      description: 'Lines at points of the values, comma separated: median, mean, or a percentile such as p90 or p95.',
    },
    limit: {
      type: 'number',
      description: 'A threshold: a line at it, the ranges past it in the signal colour, and the share of rows past it said above the chart (response times over a target, orders under a minimum).',
    },
    'limit-label': {
      type: 'string',
      description: 'Name of the line at limit. Default: Limit.',
    },
    better: {
      type: 'enum',
      values: ['down', 'up'],
      default: 'down',
      description: 'down: values over the limit are the trouble. up: values under it are.',
    },
  },
  example: '<pt-histogram data="orders" value="amount" format="money0" label="Order amount" title="Orders by amount"></pt-histogram>',
};
