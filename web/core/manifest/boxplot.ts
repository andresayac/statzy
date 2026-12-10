import { dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const boxplot: ComponentManifest = {
  tag: 'pt-boxplot',
  title: 'Spread by group',
  description: 'How the values of each group are spread, to compare groups: a box for the middle half of the values with a line at the median, whiskers for the rest and dots for values far from the others (delivery days by carrier, order amounts by channel, call minutes by team). One row per item, not aggregated; for the shape of one group in detail, use pt-histogram.',
  attributes: {
    data: dataAttr('one row per item'),
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Numeric column whose spread is shown.',
    },
    group: {
      type: 'column',
      of: 'data',
      description: 'Column with the group of each row: one box per group. Without it, one box for all the rows.',
    },
    format: {
      type: 'format',
      description: 'How to show the values.',
    },
    sort: {
      type: 'enum',
      values: ['none', 'median'],
      default: 'none',
      description: 'none: the order the groups come in. median: the highest median first.',
    },
    limit: {
      type: 'number',
      default: 12,
      min: 1,
      max: 30,
      description: 'Groups at most.',
    },
    title: titleAttr('rows'),
  },
  example: '<pt-boxplot data="delivery_days" group="carrier" value="days" format="dec1" sort="median" title="Delivery days by carrier"></pt-boxplot>',
};
