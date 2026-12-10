import { dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const diverging: ComponentManifest = {
  tag: 'pt-diverging',
  title: 'Changes either side of zero',
  description: 'What moved a figure, and which way: one bar per item from a middle line, to the right for a rise and to the left for a fall, from the largest gain to the largest drop, with the net change and a sentence naming the biggest gain and the biggest drop (change in sales by region, what drove a metric, positive and negative mentions). One row per item with a signed value. It writes the net change and names the biggest gain and drop: no key figures for them are needed beside it.',
  attributes: {
    data: dataAttr('one row per item'),
    name: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the name of each item.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with each change, with its sign.',
    },
    format: {
      type: 'format',
      description: 'How to show the changes.',
    },
    better: {
      type: 'enum',
      values: ['up', 'down'],
      default: 'up',
      description: 'up: a rise is good news. down: a fall is (costs, complaints).',
    },
    sort: {
      type: 'enum',
      values: ['desc', 'none'],
      default: 'desc',
      description: 'desc: the largest gain first and the largest drop last. none: the order of the rows.',
    },
    limit: {
      type: 'number',
      default: 12,
      min: 2,
      max: 40,
      description: 'Items at most: the largest changes either way.',
    },
    net: {
      type: 'boolean',
      default: true,
      description: 'Show the net change of every row above the bars.',
    },
    'net-label': {
      type: 'string',
      description: 'What the net change is, beside it. Default: Net change.',
    },
    title: titleAttr('it'),
  },
  example: '<pt-diverging data="change_by_channel" name="channel" value="change" format="money0" net-label="Revenue, change on last month" title="What moved revenue"></pt-diverging>',
};
