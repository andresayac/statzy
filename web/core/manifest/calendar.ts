import { dataAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const calendar: ComponentManifest = {
  tag: 'pt-calendar',
  title: 'Calendar',
  description: 'Days of the year as a calendar, each shaded by its value (orders per day, absences): weekly and seasonal rhythms at a glance. Shows up to the last 53 weeks of the data.',
  attributes: {
    data: dataAttr('one row per day (rows of the same day are combined)'),
    date: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the date (YYYY-MM-DD) or date and time.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the value of each day.',
    },
    aggregate: {
      type: 'enum',
      values: ['sum', 'avg', 'min', 'max', 'count', 'first', 'last'],
      default: 'sum',
      description: 'How rows of the same day combine.',
    },
    format: {
      type: 'format',
      description: 'How to show the values.',
    },
    title: titleAttr('chart'),
    height: heightAttr({ min: 140, max: 600, defaultText: '210' }),
  },
  example: '<pt-calendar data="orders_by_day" date="day" value="orders" format="int" title="Orders per day"></pt-calendar>',
};
