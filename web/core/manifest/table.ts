import { changeAttr, clickFiltersAttr, clickTabAttr, dataAttr, drillAttr, maxHeightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const table: ComponentManifest = {
  tag: 'pt-table',
  title: 'Table',
  description: 'Rows of a data source as a table the viewer can sort and search. Numbers align right and use the formats you give.',
  attributes: {
    'max-height': maxHeightAttr(),
    data: dataAttr(),
    columns: {
      type: 'columns',
      of: 'data',
      description: 'Columns to show, comma separated, in order. Default: all.',
    },
    headers: {
      type: 'string',
      description: 'Header texts, comma separated, in the order of columns. Default: the column names.',
    },
    formats: {
      type: 'string',
      syntax: 'column-formats',
      description: 'Formats per column, e.g. leads:num,rate:pct,cost:money:currency (each row in the currency of its currency column). Totals never add up rows in different currencies.',
    },
    search: {
      type: 'boolean',
      default: false,
      description: 'Show a search box.',
    },
    dense: {
      type: 'boolean',
      default: false,
      description: 'Smaller text and padding, for tables with many columns.',
    },
    'max-rows': {
      type: 'number',
      min: 1,
      max: 1000,
      default: 50,
      description: 'Rows shown at first. Show more adds 200 at a time, up to 1,000; past that the table points to the CSV download.',
    },
    title: titleAttr('table'),
    details: {
      type: 'string',
      syntax: 'column-pairs',
      description: 'Second line under a cell, as column:other_column pairs separated by commas, e.g. campaign:campaign_id.',
    },
    chips: {
      type: 'columns',
      of: 'data',
      description: 'Columns shown as small labels.',
    },
    bars: {
      type: 'columns',
      of: 'data',
      description: 'Numeric columns that get a bar next to each value, as long as the value against the largest shown: to compare rows at a glance.',
    },
    split: {
      type: 'columns',
      of: 'data',
      description: "Two or more columns drawn together as one bar of 100 % in a column of its own, after the others: each part is its share of the row's sum of them (outcomes of the leads, bands of time). A legend over the table names the parts. Without columns, these are not shown again as numbers.",
    },
    'split-labels': {
      type: 'string',
      description: "Names of the split's parts, comma separated, in its order. Default: the column names.",
    },
    'split-header': {
      type: 'string',
      description: 'Header of the split column. Default: Split.',
    },
    'split-scale': {
      type: 'enum',
      values: ['categories', 'accent', 'good', 'bad', 'warn'],
      default: 'categories',
      description: 'Colours of the parts. categories: one colour each, for parts with no order. accent, good, bad or warn: shades of that colour, the lightest first, for parts in an order (e.g. bad for bands of lost time, from short to long).',
    },
    'split-colors': {
      type: 'string',
      syntax: 'colors',
      description: 'A colour for each part, comma separated in its order, when the parts mean something: s1 to s8 (the palette), neutral (grey, for parts like not reached or unknown), accent, good, bad or warn, e.g. "s6,s1,neutral". Takes the place of split-scale.',
    },
    'split-after': {
      type: 'column',
      of: 'data',
      description: 'Column the split comes after, one of columns. Default: after the last.',
    },
    lights: {
      type: 'string',
      syntax: 'lights',
      description: 'Status lights by thresholds, as column:better:good:warn, comma separated. better is up (higher is better: good from the first number, warn from the second) or down (lower is better: good up to the first, warn up to the second); anything else is bad. Each status has a shape and a word, not only a colour. E.g. "margin:up:0.3:0.15, cpl:down:20:35".',
    },
    highlight: {
      type: 'condition',
      of: 'data',
      description: 'Rows that match get a warning background, e.g. leads == 0.',
    },
    compare: {
      type: 'string',
      syntax: 'compare',
      description: 'Changes against the previous period under some cells: column:previous_column:better pairs, e.g. "spend:spend_prev:none, cpc:cpc_prev:down". better is up, down or none.',
    },
    change: changeAttr(),
    download: {
      type: 'boolean',
      default: false,
      description: "Show a button to download the table's data source as CSV.",
    },
    drill: drillAttr('the figure'),
    'drill-cells': {
      type: 'string',
      syntax: 'column-values',
      description: 'Columns whose figures open the detail list, with the value each sends: column:value pairs, e.g. "leads:all, contacted:contacted". Zero and empty cells stay plain.',
    },
    'drill-param': {
      type: 'string',
      description: 'Input of the detail list that receives the value from drill-cells. Default: figure.',
    },
    'click-filters': clickFiltersAttr({ on: 'a row', from: 'columns', example: 'person:ext, day:day', more: 'The cells of click-column become links.', view: 'a view of one person, client or day' }),
    'click-tab': clickTabAttr('a row'),
    'click-column': {
      type: 'column',
      of: 'data',
      description: 'Column whose cells are the links. Default: the first one shown.',
    },
    edit: {
      type: 'edit',
      description: 'An editable table the page declares in "edits": the cells of its columns can be changed by team members who are not viewers, and a row that does not exist yet is added. The data source must have the key and the columns.',
    },
    'drill-row': {
      type: 'string',
      syntax: 'input-columns',
      description: 'Inputs taken from the clicked row: input:column pairs, or a column name when both are the same, e.g. "campaign_ref, brand".',
    },
    where: {
      type: 'condition',
      of: 'data',
      description: 'Only rows that match are shown, e.g. is_total == 0.',
    },
    'total-row': {
      type: 'condition',
      of: 'data',
      description: 'Rows that match are totals: shown at the bottom in bold, never sorted or searched, e.g. is_total == 1.',
    },
    totals: {
      type: 'columns',
      of: 'data',
      description: 'Adds a total row: these columns are added up over the rows shown (after search). Include hidden columns that compare or ratios need, e.g. spend_prev.',
    },
    ratios: {
      type: 'string',
      syntax: 'ratios',
      description: 'Total row cells computed from the sums, e.g. "ctr=clicks/impressions*100, cpc=spend/clicks". Each name is a column.',
    },
    'totals-label': {
      type: 'string',
      description: 'Text of the total row\'s first cell; {n} is the number of rows, e.g. "Total ({n} campaigns)". A row of total-row whose first cell is empty is named the same way.',
    },
  },
  example: '<pt-table data="by_campaign" columns="brand,source,campaign,leads,sales,rate" headers="Brand,Source,Campaign,Leads,Sales,Conversion" formats="leads:num,sales:num,rate:pct" details="campaign:campaign_id" chips="source" highlight="leads == 0" search="true"></pt-table>',
};
