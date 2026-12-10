import { clickFiltersAttr, clickTabAttr, dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const board: ComponentManifest = {
  tag: 'pt-board',
  title: 'Board by stage',
  description: 'Items in columns by stage, as on a board: open deals by stage, tickets by status, orders by step. Each column says how many items it has and their total; each card shows its name, a line under it, its amount, who has it, its status as a tag and how many days it has waited, marked when past stuck. It only shows: moving a card is done where the data lives. One row per item.',
  attributes: {
    data: dataAttr('one row per item'),
    stage: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the stage (the column of the board each item goes in).',
    },
    name: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the name on each card.',
    },
    stages: {
      type: 'string',
      description: 'The stages in order, comma separated, e.g. "New, Qualified, Proposal, Won": each is a column even when it has no items. Stages left out follow, as they come.',
    },
    subtitle: {
      type: 'column',
      of: 'data',
      description: 'Column with a line under the name (the client, the product).',
    },
    value: {
      type: 'column',
      of: 'data',
      description: 'Column with an amount on each card; each column adds them up.',
    },
    format: {
      type: 'format',
      description: 'How to show the amounts.',
    },
    who: {
      type: 'column',
      of: 'data',
      description: 'Column with who has the item.',
    },
    status: {
      type: 'column',
      of: 'data',
      description: "Column with the item's status, shown as a tag.",
    },
    tones: {
      type: 'string',
      syntax: 'tones',
      description: 'Which statuses are good news, a warning or bad news, as status:tone pairs with tone good, warn or bad, e.g. "Won:good, At risk:warn, Lost:bad". The rest stay neutral.',
    },
    age: {
      type: 'column',
      of: 'data',
      description: 'Column with the days the item has been in its stage.',
    },
    stuck: {
      type: 'number',
      min: 1,
      description: 'With age: from this many days in a stage, a card is marked as waiting too long.',
    },
    sort: {
      type: 'enum',
      values: ['none', 'value', 'age'],
      default: 'none',
      description: 'Order of the cards in each column: none (the order of the rows), value (the largest first) or age (the longest waiting first).',
    },
    limit: {
      type: 'number',
      default: 8,
      min: 1,
      max: 50,
      description: 'Cards per column at most; the column says how many more it has.',
    },
    'click-filters': clickFiltersAttr({ on: 'a card’s name', from: 'row', example: 'deal:deal_id', view: 'a view of the item clicked' }),
    'click-tab': clickTabAttr('a card’s name'),
    title: titleAttr('board'),
  },
  example: '<pt-board data="open_deals" stage="stage" name="deal" subtitle="client" value="amount" format="money0" who="owner" age="days_in_stage" stuck="14" stages="New, Qualified, Proposal, Negotiation" sort="value" title="Open deals"></pt-board>',
};
