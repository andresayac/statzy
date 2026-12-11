import { clickFiltersAttr, clickTabAttr, dataAttr, eventsAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const barChart: ComponentManifest = {
  tag: 'pt-bar-chart',
  title: 'Bar chart',
  description: 'Compares values across categories. One bar per row; several y columns make grouped (or stacked) bars. Horizontal bars suit long category names and rankings. percent stacks them as shares of each category (100 %). target draws a line across at a goal or a limit.',
  attributes: {
    data: dataAttr('one row per category'),
    x: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the category names.',
    },
    y: {
      type: 'columns',
      of: 'data',
      required: true,
      description: 'Column(s) with the values, comma separated. Each column is a series.',
    },
    labels: {
      type: 'string',
      description: 'Series names to show, comma separated, in the order of y. Default: the column names.',
    },
    orientation: {
      type: 'enum',
      values: ['vertical', 'horizontal'],
      default: 'vertical',
      description: 'Bar direction.',
    },
    stacked: {
      type: 'boolean',
      default: false,
      description: 'Stack the series instead of grouping them.',
    },
    percent: {
      type: 'boolean',
      default: false,
      description: 'With several y columns: each category as 100 %, its bars stacked as shares of it (the tooltip also gives each amount). For how a whole splits, such as channels within each month.',
    },
    sort: {
      type: 'enum',
      values: ['none', 'asc', 'desc'],
      default: 'none',
      description: 'Order bars by the first value column.',
    },
    limit: {
      type: 'number',
      min: 1,
      max: 200,
      description: 'Show only the first N categories (after sorting). Without it the chart draws the first 50 and says how many there are.',
    },
    format: {
      type: 'format',
      description: "How to show the values. For money: money or money0 in the page's currency, money:EUR for a fixed one, or money:currency to take each row's currency from that column. Amounts in several currencies are not drawn on one scale.",
    },
    title: titleAttr('chart'),
    height: heightAttr({ min: 160, max: 800, default: 280 }),
    'click-filters': clickFiltersAttr({ on: 'a bar', from: 'row', example: 'person:ext', view: 'a view of the category clicked' }),
    'click-tab': clickTabAttr('a bar'),
    target: {
      type: 'number',
      description: 'A line across the chart at this value (a goal, a budget, a limit), dashed, with its name and value at its end. The value axis reaches it when the bars stay short of it. Not with percent.',
    },
    'target-label': {
      type: 'string',
      description: 'Name of the line drawn at target. Default: Target.',
    },
    events: eventsAttr(),
  },
  example: '<pt-bar-chart data="by_campaign" x="campaign" y="sales" orientation="horizontal" sort="desc" format="num" title="Sales by campaign"></pt-bar-chart>',
};
