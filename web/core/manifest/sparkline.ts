import { changeAttr, dataAttr, heightAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const sparkline: ComponentManifest = {
  tag: 'pt-sparkline',
  title: 'Figure with trend',
  description: 'A key figure with its trend: the number (the last value by default, or a sum, average…), a small line of every value in the order of x, and the change from the first point to the last. Put several inside an element with class="kpis" to make a row of figures, next to pt-kpi.',
  attributes: {
    label: {
      type: 'string',
      required: true,
      description: 'Text above the number.',
    },
    data: dataAttr('one row per point (a day, a week…)'),
    x: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column the line follows, usually a date. Dates and numbers are put in order; text keeps the order of the rows.',
    },
    y: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the values.',
    },
    aggregate: {
      type: 'enum',
      values: ['last', 'first', 'sum', 'avg', 'min', 'max', 'count'],
      default: 'last',
      description: 'How the rows become the number shown. Default: the last value.',
    },
    format: {
      type: 'format',
      description: 'How to show the number.',
    },
    better: {
      type: 'enum',
      values: ['up', 'down', 'none'],
      default: 'none',
      description: 'Whether a rise is good (up) or bad (down), to colour the change; none keeps it grey.',
    },
    change: changeAttr(),
    area: {
      type: 'boolean',
      default: false,
      description: 'Shade the area under the line.',
    },
    height: heightAttr({ min: 20, max: 160, default: 40, of: 'line' }),
  },
  example: '<div class="kpis"><pt-sparkline label="Orders" data="daily" x="day" y="orders" aggregate="sum" format="int" better="up"></pt-sparkline></div>',
};
