import { dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const feed: ComponentManifest = {
  tag: 'pt-feed',
  title: 'Event list',
  description: 'What happened, event by event: the latest orders, incidents, visits or changes, newest first and grouped by day, each with a line of detail, who did it, its status as a tag and an amount. With sort="asc" it is what is coming (deadlines, renewals). One row per event; for many rows to search and sort, use pt-table.',
  attributes: {
    data: dataAttr('one row per event'),
    text: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with what happened, in a few words.',
    },
    time: {
      type: 'column',
      of: 'data',
      description: 'Column with when it happened (a date, or a date and time): events are ordered by it and grouped by day. Other text is shown as it comes.',
    },
    detail: {
      type: 'column',
      of: 'data',
      description: 'Column with a second line under each event.',
    },
    who: {
      type: 'column',
      of: 'data',
      description: 'Column with who or what did it (a person, a source).',
    },
    status: {
      type: 'column',
      of: 'data',
      description: "Column with the event's status, shown as a tag.",
    },
    tones: {
      type: 'string',
      syntax: 'tones',
      description: 'Which statuses are good news, a warning or bad news, as status:tone pairs with tone good, warn or bad, e.g. "Paid:good, Late:warn, Failed:bad". The rest stay neutral.',
    },
    value: {
      type: 'column',
      of: 'data',
      description: 'Column with an amount, shown at the right of each event.',
    },
    format: {
      type: 'format',
      description: 'How to show the amount.',
    },
    sort: {
      type: 'enum',
      values: ['desc', 'asc', 'none'],
      default: 'desc',
      description: 'desc: the newest first. asc: the oldest first (what is coming). none: the order of the rows.',
    },
    limit: {
      type: 'number',
      default: 10,
      min: 1,
      max: 50,
      description: 'Events at most.',
    },
    title: titleAttr('list'),
  },
  example: '<pt-feed data="recent_orders" text="what" time="at" who="agent" status="status" tones="Paid:good, Pending:warn, Refunded:bad" value="amount" format="money" limit="6" title="Latest orders"></pt-feed>',
};
