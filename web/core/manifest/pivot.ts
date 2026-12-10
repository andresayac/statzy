import { dataAttr, maxHeightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const pivot: ComponentManifest = {
  tag: 'pt-pivot',
  title: 'Pivot table',
  description: 'Turns rows into a grid: the values of one or more columns become the rows, the values of another column become the columns (a month, a channel…), and each cell combines the value of the rows it covers. Row and column totals count every row. heat shades the cells by size. Use it to compare two dimensions at once.',
  attributes: {
    'max-height': maxHeightAttr(),
    data: dataAttr(),
    rows: {
      type: 'columns',
      of: 'data',
      required: true,
      description: 'Column(s) whose values become the rows, comma separated.',
    },
    columns: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column whose values become the columns. Dates and numbers are put in order.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the values the cells combine.',
    },
    aggregate: {
      type: 'enum',
      values: ['sum', 'avg', 'min', 'max', 'count', 'first', 'last'],
      default: 'sum',
      description: 'How the rows of a cell become its value.',
    },
    format: {
      type: 'format',
      description: 'How to show the values.',
    },
    headers: {
      type: 'string',
      description: 'Headers of the row columns, comma separated, in the order of rows.',
    },
    totals: {
      type: 'boolean',
      default: true,
      description: 'Show a total column and a total row.',
    },
    subtotals: {
      type: 'boolean',
      default: false,
      description: 'With two or more row columns: the rows of each value of the first column together, followed by a subtotal row.',
    },
    heat: {
      type: 'boolean',
      default: false,
      description: 'Shade each cell by its size against the largest.',
    },
    sort: {
      type: 'enum',
      values: ['none', 'total', 'label'],
      default: 'none',
      description: 'Order of the rows: as they come, by their total (largest first) or by their name.',
    },
    'max-columns': {
      type: 'number',
      min: 1,
      max: 60,
      default: 24,
      description: 'Columns shown at most; the rest are said in a note and still counted in the totals.',
    },
    title: titleAttr('table'),
  },
  example: '<pt-pivot data="revenue_by_month" rows="region" columns="month" value="revenue" format="money0" sort="total" heat title="Revenue by region and month"></pt-pivot>',
};
