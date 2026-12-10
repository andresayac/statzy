import { changeAttr, clickFiltersAttr, clickTabAttr, dataAttr, drillAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const leaderboard: ComponentManifest = {
  tag: 'pt-leaderboard',
  title: 'Ranking',
  description: 'A ranked list: who or what comes first, each with its place, its value and a bar against the first of the list (top products, agents by sales, slowest pages). With compare, each row shows its change since the previous period, or with rank-change how many places it moved. One row per item, already added up. shape="podium" puts the first three on a podium. Each row writes its place, value, change and share: no table of the same numbers is needed beside it.',
  attributes: {
    data: dataAttr('one row per item'),
    name: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the name of each item.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the value the list is ranked by.',
    },
    subtitle: {
      type: 'columns',
      of: 'data',
      description: 'Columns with a few words beside the name (team, category), comma separated; several are joined with a dot.',
    },
    format: {
      type: 'format',
      description: 'How to show the values.',
    },
    sort: {
      type: 'enum',
      values: ['desc', 'asc', 'none'],
      default: 'desc',
      description: 'desc: the largest first. asc: the smallest first (a cost, a time). none: the order of the rows.',
    },
    limit: {
      type: 'number',
      default: 10,
      min: 1,
      max: 100,
      description: 'Rows shown at first; a button shows the rest (up to 100).',
    },
    share: {
      type: 'boolean',
      default: false,
      description: "Show each row's share of the total of every row.",
    },
    fields: {
      type: 'columns',
      of: 'data',
      description: 'More figures of each row, small, under its bar (calls, hours, conversion), comma separated.',
    },
    headers: {
      type: 'string',
      description: 'Labels of the fields, comma separated, in their order. Default: the column names.',
    },
    formats: {
      type: 'string',
      syntax: 'column-formats',
      description: 'Formats of the fields, e.g. hours:hms,conversion:pct.',
    },
    compare: {
      type: 'column',
      of: 'data',
      description: 'Column with the value of the previous period: each row shows its change.',
    },
    'rank-change': {
      type: 'boolean',
      default: false,
      description: 'With compare: show how many places each row moved in the ranking, instead of the change of its value.',
    },
    better: {
      type: 'enum',
      values: ['up', 'down', 'none'],
      default: 'none',
      description: 'Whether a higher value is good (up) or bad (down), to colour the change; none keeps it grey.',
    },
    change: changeAttr(),
    'click-filters': clickFiltersAttr({ on: 'a name', from: 'row', example: 'person:agent', view: 'a view of the item clicked' }),
    'click-tab': clickTabAttr('a name'),
    drill: drillAttr('a name', 'Takes the place of click-filters.'),
    'drill-row': {
      type: 'string',
      syntax: 'input-columns',
      description: 'Inputs of the detail list taken from the clicked row: input:column pairs, or a column name when both are the same, e.g. "agent, site".',
    },
    title: titleAttr('list'),
    shape: {
      type: 'enum',
      values: ['list', 'podium'],
      default: 'list',
      description: 'list: every row in the list. podium: the first three on steps as tall as their values, the rest listed under them (with sort desc or asc and values above zero).',
    },
  },
  example: '<pt-leaderboard data="sales_by_agent" name="agent" subtitle="team" value="sales" compare="previous_sales" better="up" share limit="5" title="Sales by agent"></pt-leaderboard>',
};
