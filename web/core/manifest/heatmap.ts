import { dataAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const heatmap: ComponentManifest = {
  tag: 'pt-heatmap',
  title: 'Heat map',
  description: 'A grid of two categories (weekday by hour, region by month) with each cell shaded by its value; few cells also show their number. Good to find when or where something peaks.',
  attributes: {
    data: dataAttr('one row per cell (rows of the same cell are combined)'),
    x: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the columns of the grid. Dates and numbers are put in order.',
    },
    y: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the rows of the grid.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the value of each cell.',
    },
    aggregate: {
      type: 'enum',
      values: ['sum', 'avg', 'min', 'max', 'count', 'first', 'last'],
      default: 'sum',
      description: 'How rows of the same cell combine.',
    },
    format: {
      type: 'format',
      description: 'How to show the values.',
    },
    'max-x': {
      type: 'number',
      default: 60,
      min: 1,
      max: 100,
      description: 'Grid columns at most.',
    },
    'max-y': {
      type: 'number',
      default: 40,
      min: 1,
      max: 100,
      description: 'Grid rows at most.',
    },
    title: titleAttr('chart'),
    height: heightAttr({ min: 160, max: 1200, defaultText: 'by the number of rows' }),
  },
  example: '<pt-heatmap data="calls_by_hour" x="hour" y="weekday" value="calls" format="int" title="Calls by weekday and hour"></pt-heatmap>',
};
