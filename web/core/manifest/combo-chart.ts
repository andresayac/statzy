import { dataAttr, eventsAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const comboChart: ComponentManifest = {
  tag: 'pt-combo-chart',
  title: 'Bars and lines',
  description: 'Bars and lines on one chart over the same categories or dates: an amount as bars and a rate or average as a line (spend and cost per order, orders and conversion). When the lines are measured another way (line-format differs from format) they get their own axis at the right. Dates and numbers are drawn in their order; other categories in the order of the rows.',
  attributes: {
    data: dataAttr(),
    x: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the categories or dates.',
    },
    bars: {
      type: 'columns',
      of: 'data',
      required: true,
      description: 'Column(s) drawn as bars, comma separated, on the left axis.',
    },
    lines: {
      type: 'columns',
      of: 'data',
      required: true,
      description: 'Column(s) drawn as lines over the bars, comma separated.',
    },
    'bar-labels': {
      type: 'string',
      description: 'Legend names of the bars, comma separated, in the order of bars. Default: the column names.',
    },
    'line-labels': {
      type: 'string',
      description: 'Legend names of the lines, comma separated, in the order of lines.',
    },
    format: {
      type: 'format',
      description: "How to show the bars' values (left axis).",
    },
    'line-format': {
      type: 'format',
      description: "How to show the lines' values. When it differs from format, the lines get their own axis at the right.",
    },
    limit: {
      type: 'number',
      min: 1,
      max: 200,
      description: 'Show only the first N categories. Without it the chart draws the first 50 and says how many there are.',
    },
    title: titleAttr('chart'),
    height: heightAttr({ min: 160, max: 800, default: 280 }),
    events: eventsAttr(),
  },
  example: '<pt-combo-chart data="daily" x="day" bars="spend" lines="cost_per_order" bar-labels="Spend" line-labels="Cost per order" format="money0" line-format="money" title="Spend and cost per order"></pt-combo-chart>',
};
