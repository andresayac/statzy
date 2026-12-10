import { dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const progress: ComponentManifest = {
  tag: 'pt-progress',
  title: 'Progress toward a goal',
  description: 'How far a figure has come toward its goal: a bar, the share reached and what is left. With better="down" it is a limit to stay under instead (a budget): passing it is marked. With by, one bar per group (a campaign, a brand…), each against its own goal. The goal comes from a column (goal) or is a fixed number (target). shape="ring" draws rings instead of bars.',
  attributes: {
    label: {
      type: 'string',
      description: "Name above the bar. With by, each group's name is shown instead.",
    },
    data: dataAttr(),
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the value reached.',
    },
    goal: {
      type: 'column',
      of: 'data',
      description: 'Column with the goal. Use it or target.',
    },
    target: {
      type: 'number',
      min: 0,
      description: 'A fixed goal, when the data has no goal column.',
    },
    aggregate: {
      type: 'enum',
      values: ['sum', 'avg', 'min', 'max', 'count', 'first', 'last'],
      default: 'sum',
      description: 'How the rows (of a group) become the value reached.',
    },
    'goal-aggregate': {
      type: 'enum',
      values: ['first', 'sum', 'avg', 'min', 'max', 'last'],
      default: 'first',
      description: 'How the rows (of a group) become the goal: first when every row repeats it, sum when each row holds a part of it.',
    },
    by: {
      type: 'column',
      of: 'data',
      description: 'One bar per value of this column, each against its own goal (up to 30).',
    },
    format: {
      type: 'format',
      description: 'How to show the value and the goal.',
    },
    better: {
      type: 'enum',
      values: ['up', 'down'],
      default: 'up',
      description: 'up: a goal to reach. down: a limit to stay under, such as a budget.',
    },
    title: titleAttr('bars'),
    shape: {
      type: 'enum',
      values: ['bar', 'ring'],
      default: 'bar',
      description: 'bar: one bar per goal. ring: a ring per goal that closes as it is reached, with the share in its middle; several rings sit side by side.',
    },
  },
  example: '<pt-progress data="spend_by_campaign" by="campaign" value="spend" goal="budget" better="down" format="money0" title="Spend against budget"></pt-progress>',
};
