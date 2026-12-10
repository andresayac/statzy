import { changeAttr, dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const metricList: ComponentManifest = {
  tag: 'pt-metric-list',
  title: 'List of metrics',
  description: "Several metrics in a compact list, one per line: its name, a small line of its trend, its value and its change (since its first point, or against a previous period's column). For a side panel of key numbers that would take a row of cards each. Data in long form: one row per metric and point (metric, day, value).",
  attributes: {
    data: dataAttr('one row per metric and point'),
    metric: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the name of the metric.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the values.',
    },
    x: {
      type: 'column',
      of: 'data',
      description: 'Column each trend follows, usually a date. Without it there is no trend.',
    },
    previous: {
      type: 'column',
      of: 'data',
      description: "Column with the previous period's value: the change is against it. Without it, the change is since the first point.",
    },
    aggregate: {
      type: 'enum',
      values: ['last', 'first', 'sum', 'avg', 'min', 'max', 'count'],
      description: "How a metric's rows become its value. Default: last with x, sum without it.",
    },
    metrics: {
      type: 'string',
      description: 'The metrics to show, in order, comma separated. Default: all, as they come.',
    },
    formats: {
      type: 'string',
      syntax: 'name-formats',
      description: 'Formats by metric name, e.g. "Revenue:money0, Conversion:ratio".',
    },
    better: {
      type: 'string',
      syntax: 'better',
      description: 'Whether a rise is good or bad, by metric name, e.g. "Revenue:up, Refunds:down"; the rest stay grey.',
    },
    change: changeAttr(),
    title: titleAttr('list'),
  },
  example: '<pt-metric-list data="metrics_daily" metric="metric" x="day" value="value" formats="Revenue:money0, Orders:int, Conversion:ratio, Refunds:int" better="Revenue:up, Orders:up, Conversion:up, Refunds:down" title="Each day, last two weeks"></pt-metric-list>',
};
