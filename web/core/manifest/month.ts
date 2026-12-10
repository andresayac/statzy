import { dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const month: ComponentManifest = {
  tag: 'pt-month',
  title: 'Month of events',
  description: "A month as a calendar, with each day's events in it (launches, visits, deliveries, holidays, deadlines): arrows go to the months before and after, and the day picked lists its events in full under the grid. Events of several days show on each of them; statuses take the tone the page gives them. In a narrow block each day shows a dot per event. One row per event.",
  attributes: {
    data: dataAttr('one row per event'),
    date: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the day the event is on, or starts (a date, or a date and time).',
    },
    text: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the event, in a few words.',
    },
    end: {
      type: 'column',
      of: 'data',
      description: 'Column with the day it ends, for events of several days (up to 31).',
    },
    status: {
      type: 'column',
      of: 'data',
      description: "Column with the event's status or kind, shown as a tag.",
    },
    tones: {
      type: 'string',
      syntax: 'tones',
      description: 'Which statuses are good news, a warning or bad news, as status:tone pairs with tone good, warn or bad, e.g. "Confirmed:good, Tentative:warn, Cancelled:bad". The rest stay neutral.',
    },
    month: {
      type: 'string',
      description: 'The month shown first, YYYY-MM or a date (it may come from a filter: {{filters.range.from}}). Default: the month of the first event.',
    },
    title: titleAttr('calendar'),
  },
  example: '<pt-month data="team_events" date="day" end="until" text="event" status="kind" tones="Launch:good, Deadline:warn, Holiday:bad" title="Team calendar"></pt-month>',
};
