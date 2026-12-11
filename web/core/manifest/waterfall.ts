import { dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const waterfall: ComponentManifest = {
  tag: 'pt-waterfall',
  title: 'Bridge between totals',
  description: 'How a total came to be, step by step: each row adds to or takes from a running total, drawn as a bar that starts where the one before ended, and the closing total is worked out at the end (revenue down to profit, recurring revenue from the start to the end of a month, what moved a figure between two periods). One row per step, in order, with a signed amount. Up to 30 steps are drawn: past that, the last ones are added together into one step, and the closing total counts every row.',
  attributes: {
    data: dataAttr('one row per step, in order'),
    x: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the name of each step.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: "Column with each step's amount: a positive one adds, a negative one takes away.",
    },
    opening: {
      type: 'boolean',
      default: false,
      description: 'The first row is the total everything starts from (the opening balance) and the rest are changes. Without it, every row is a change from zero.',
    },
    'end-label': {
      type: 'string',
      description: 'Name of the closing total. Default: Total.',
    },
    format: {
      type: 'format',
      description: 'How to show the amounts.',
    },
    better: {
      type: 'enum',
      values: ['up', 'down'],
      default: 'up',
      description: 'up: a step that adds is good news. down: a step that takes away is (costs, incidents).',
    },
    title: titleAttr('it'),
  },
  example: '<pt-waterfall data="revenue_bridge" x="step" value="amount" opening end-label="Closing" format="money0" title="Recurring revenue this month"></pt-waterfall>',
};
