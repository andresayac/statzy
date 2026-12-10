import { changeAttr, dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const dumbbell: ComponentManifest = {
  tag: 'pt-dumbbell',
  title: 'Before and after',
  description: 'Two values per row on one scale, joined by a line: before and after, last year and this one, plan and actual. It shows at a glance who moved, which way and how far. With better, rows that got worse are drawn in grey and marked. One row per item.',
  attributes: {
    data: dataAttr('one row per item'),
    name: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the name of each row.',
    },
    from: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the first value (before, the previous period, the plan).',
    },
    to: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the second value (after, this period, the actual).',
    },
    'from-label': {
      type: 'string',
      description: 'What the first value is, in the legend. Default: Before.',
    },
    'to-label': {
      type: 'string',
      description: 'What the second value is, in the legend. Default: After.',
    },
    format: {
      type: 'format',
      description: 'How to show the values.',
    },
    better: {
      type: 'enum',
      values: ['up', 'down', 'none'],
      default: 'none',
      description: 'Whether a rise is good (up) or bad (down), to mark the rows that got worse; none marks none.',
    },
    change: changeAttr(),
    sort: {
      type: 'enum',
      values: ['none', 'change', 'value'],
      default: 'none',
      description: 'none: the order of the rows. change: the largest gain first. value: the largest second value first.',
    },
    limit: {
      type: 'number',
      default: 12,
      min: 1,
      max: 40,
      description: 'Rows at most.',
    },
    title: titleAttr('rows'),
  },
  example: '<pt-dumbbell data="sales_by_agent" name="agent" from="previous_sales" to="sales" from-label="Last month" to-label="This month" better="up" sort="change" title="Sales, last month and this one"></pt-dumbbell>',
};
