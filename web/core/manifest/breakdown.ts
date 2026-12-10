import { dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const breakdown: ComponentManifest = {
  tag: 'pt-breakdown',
  title: 'Parts of a whole',
  description: 'How a total splits into a few parts: the total, one bar split in segments (or a ring, or a grid of a hundred squares) and each part with its value and its share. For up to eight parts (the smallest go together into "Other"). For many parts, or parts inside parts, use pt-treemap; to compare the mix of several groups, a pt-bar-chart with percent. It lists each part\'s value and share: no table of the same numbers is needed beside it.',
  attributes: {
    data: dataAttr(),
    group: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the name of each part. Rows of the same part are added up.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the amounts, zero or more.',
    },
    format: {
      type: 'format',
      description: 'How to show the amounts.',
    },
    shape: {
      type: 'enum',
      values: ['bar', 'donut', 'waffle'],
      default: 'bar',
      description: 'bar: one bar split in segments. donut: a ring with the total in its middle. waffle: a grid of a hundred squares, each 1 % of the total.',
    },
    limit: {
      type: 'number',
      default: 6,
      min: 2,
      max: 8,
      description: 'Parts at most; the smallest go together into "Other".',
    },
    sort: {
      type: 'enum',
      values: ['desc', 'none'],
      default: 'desc',
      description: 'desc: the largest part first. none: the order of the rows (stages, ratings).',
    },
    'total-label': {
      type: 'string',
      description: 'What the total is, beside it (Revenue, Tickets). Default: Total.',
    },
    title: titleAttr('it'),
  },
  example: '<pt-breakdown data="sales_by_product" group="category" value="revenue" format="money0" total-label="Revenue" title="Revenue by category"></pt-breakdown>',
};
