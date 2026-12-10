import { dataAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const timeline: ComponentManifest = {
  tag: 'pt-timeline',
  title: 'Timeline per person',
  description: 'What each person (or team, machine, room) did when: one lane each, a bar from start to end per task, shift or absence, coloured by status. For schedules and workloads. With progress and today it is a Gantt chart: bars filled as far as done, a line at today and what is late.',
  attributes: {
    data: dataAttr('one row per task or shift'),
    person: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with whose lane it goes in.',
    },
    start: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with when it starts (date or date and time).',
    },
    end: {
      type: 'column',
      of: 'data',
      description: 'Column with when it ends. Without it, each row is a moment.',
    },
    label: {
      type: 'column',
      of: 'data',
      description: 'Column with what it is (task, client), shown on hover.',
    },
    status: {
      type: 'column',
      of: 'data',
      description: 'Column whose values colour the bars, with a legend (eight at most).',
    },
    statuses: {
      type: 'string',
      description: 'The statuses in the order of their colours, comma separated, e.g. "In a call, Waiting, Break": each keeps its colour whatever else the data has (one day and another), and the legend goes in that order. Statuses left out go together.',
    },
    'max-people': {
      type: 'number',
      default: 40,
      min: 1,
      max: 100,
      description: 'Lanes at most, in the order people first appear.',
    },
    title: titleAttr('chart'),
    height: heightAttr({ min: 160, max: 1600, defaultText: 'by the number of lanes' }),
    progress: {
      type: 'column',
      of: 'data',
      description: 'Column with the share of each item done, 0 to 1 (or 0 to 100): its bar fills that far, as in a Gantt chart.',
    },
    today: {
      type: 'string',
      description: 'A line across at this day: YYYY-MM-DD, a date from a filter, or now (the clock of whoever looks). With progress, items past their end and not done are outlined and named under the chart.',
    },
  },
  example: '<pt-timeline data="visits" person="technician" start="starts_at" end="ends_at" label="client" status="status" title="Visits this week"></pt-timeline>',
};
