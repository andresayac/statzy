import { dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const status: ComponentManifest = {
  tag: 'pt-status',
  title: 'Status by day',
  description: 'A status per item and day: each row shows the status now and a strip of the last days, where trouble stands taller, with the share of days that went well (services up or down, stores open, the days each person met the goal). One row per item and day.',
  attributes: {
    data: dataAttr('one row per item and day'),
    name: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the item (a service, a store, a person).',
    },
    date: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the day.',
    },
    status: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the status that day.',
    },
    tones: {
      type: 'string',
      syntax: 'tones',
      description: 'Which statuses are good news, a warning or bad news, as status:tone pairs with tone good, warn or bad, e.g. "Up:good, Slow:warn, Down:bad". The rest stay neutral, and the share at the end of each row counts the good ones.',
      required: true,
    },
    days: {
      type: 'number',
      default: 30,
      min: 7,
      max: 90,
      description: 'Days shown, up to the latest day in the data.',
    },
    limit: {
      type: 'number',
      default: 12,
      min: 1,
      max: 40,
      description: 'Items at most.',
    },
    title: titleAttr('rows'),
  },
  example: '<pt-status data="service_status" name="service" date="day" status="status" tones="Up:good, Slow:warn, Down:bad" days="14" title="Services, last 14 days"></pt-status>',
};
