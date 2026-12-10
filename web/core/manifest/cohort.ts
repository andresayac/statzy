import { dataAttr, maxHeightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const cohort: ComponentManifest = {
  tag: 'pt-cohort',
  title: 'Cohort table',
  description: 'How each group that started together did afterwards: one row per cohort (the month people signed up, the week leads came in), one column per period since, each cell shaded by the share of the cohort still there, and an average row. For retention, repeat purchases or leads that convert with time. One row per cohort and period.',
  attributes: {
    'max-height': maxHeightAttr(),
    data: dataAttr('one row per cohort and period'),
    cohort: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the cohort (usually the date it started).',
    },
    period: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the period since the cohort started (0, 1, 2… or a date).',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: "Column with the cohort's count (or amount) in that period. The first period is the cohort's size.",
    },
    show: {
      type: 'enum',
      values: ['share', 'value'],
      default: 'share',
      description: "share: each cell as a share of its cohort's first period. value: the values as they are (rates the dataset worked out, amounts).",
    },
    format: {
      type: 'format',
      description: 'How to show the size of each cohort, and the cells with show="value".',
    },
    'cohort-label': {
      type: 'string',
      description: "Header of the first column. Default: the column's name.",
    },
    'period-label': {
      type: 'string',
      description: 'A word before each period in the header: "Month" gives Month 0, Month 1…',
    },
    average: {
      type: 'boolean',
      default: true,
      description: "A last row with the average of each period (shares weighted by each cohort's size).",
    },
    title: titleAttr('table'),
  },
  example: '<pt-cohort data="signup_cohorts" cohort="cohort" period="month" value="customers" cohort-label="Signed up" period-label="Month" title="Customers still buying, by signup month"></pt-cohort>',
};
