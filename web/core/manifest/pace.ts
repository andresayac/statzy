import { dataAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const pace: ComponentManifest = {
  tag: 'pt-pace',
  title: 'Pace toward a target',
  description: 'Whether a period is on track for its target: the running total so far, where it ends at the pace of the days gone (dashed), an even pace to the target (dotted) and the target as a line; above it, the total so far, the projection and the target, and a sentence on when it reaches the target or how short it falls, and how much a day it needs. With better="down" it is a limit to stay under, such as a budget. One row per day (several rows of a day add up); the period is the month (or quarter, year) of the latest day, or from start to end. It writes the total so far, the projection, the target and what is needed a day: no key figures for them are needed beside it.',
  attributes: {
    data: dataAttr('one row per day'),
    x: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the day.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: "Column with each day's amount.",
    },
    target: {
      type: 'number',
      min: 0,
      description: 'The target for the whole period. Use it or goal.',
    },
    goal: {
      type: 'column',
      of: 'data',
      description: 'Column with the target, read from the first row, when the dataset has it.',
    },
    'target-label': {
      type: 'string',
      description: 'Name of the target. Default: Target, or Limit with better="down".',
    },
    period: {
      type: 'enum',
      values: ['month', 'quarter', 'year'],
      default: 'month',
      description: 'The period the latest day falls in, from its first day to its last.',
    },
    start: {
      type: 'string',
      description: 'First day of the period, YYYY-MM-DD (it may come from a filter: {{filters.range.from}}). Replaces period.',
    },
    end: {
      type: 'string',
      description: 'Last day of the period, YYYY-MM-DD. Replaces period.',
    },
    format: {
      type: 'format',
      description: 'How to show the amounts.',
    },
    better: {
      type: 'enum',
      values: ['up', 'down'],
      default: 'up',
      description: 'up: a target to reach. down: a limit to stay under, such as a budget.',
    },
    title: titleAttr('it'),
    height: heightAttr({ min: 140, max: 600, default: 220, of: 'chart' }),
    days: {
      type: 'enum',
      values: ['all', 'weekdays', 'mon-sat'],
      default: 'all',
      description: 'The days the pace counts: all, weekdays (Monday to Friday) or mon-sat. For a business that sells little at weekends, weekdays: the projection grows only on those days and what it needs is said per working day. What sells on other days still adds to the total.',
    },
    holidays: {
      type: 'string',
      syntax: 'dates',
      description: 'Days the pace does not count either, YYYY-MM-DD, comma separated, e.g. "2026-12-08, 2026-12-25".',
    },
  },
  example: '<pt-pace data="sales_this_month" x="day" value="revenue" target="90000" format="money0" title="Revenue this month"></pt-pace>',
};
