import { changeAttr, dataAttr, drillAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const kpi: ComponentManifest = {
  tag: 'pt-kpi',
  title: 'Key figure',
  description: 'One large number with a label and an optional note, from a data source. Put several inside an element with class="kpis" to make a row of figures.',
  attributes: {
    label: {
      type: 'string',
      required: true,
      description: 'Text above the number.',
    },
    data: dataAttr(),
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the value.',
    },
    aggregate: {
      type: 'enum',
      values: ['first', 'sum', 'avg', 'min', 'max', 'count', 'last'],
      default: 'first',
      description: "How the rows become one number. Default: the first row's value.",
    },
    format: {
      type: 'format',
      description: 'How to show the number. For money: money or money0 in the page\'s currency, money:EUR for a fixed one, or money:currency to take each row\'s currency from that column. A figure over rows in several currencies shows "Mixed currencies" instead of a sum.',
    },
    note: {
      type: 'string',
      description: 'Small text under the number. May contain bindings, e.g. {{totals.change|pct}} vs previous period.',
    },
    tone: {
      type: 'enum',
      values: ['neutral', 'good', 'bad', 'warn'],
      default: 'neutral',
      description: 'Color of the number when it states a status.',
    },
    compare: {
      type: 'column',
      of: 'data',
      description: 'Column with the value of the previous period. Shows the change as ▲/▼ with a percentage.',
    },
    'compare-value': {
      type: 'column',
      of: 'data',
      description: 'Column compared with compare, when it is not the shown value (e.g. show conversions, compare cost per conversion).',
    },
    'compare-format': {
      type: 'format',
      description: 'Format of the previous value in the tooltip, when compare-value is set.',
    },
    better: {
      type: 'enum',
      values: ['up', 'down', 'none'],
      default: 'none',
      description: 'Which direction is good, to color the change: up (sales), down (cost per lead) or none (spend). Changes under 5 % stay grey.',
    },
    change: changeAttr(),
    drill: drillAttr('the figure'),
    'drill-set': {
      type: 'string',
      description: 'Inputs of the detail list as input:value pairs, e.g. "figure:contacted".',
    },
  },
  example: '<pt-kpi label="Sales" data="totals" value="sales" format="num" note="Confirmed orders"></pt-kpi>',
};
