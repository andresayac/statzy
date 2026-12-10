import { dataAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const scatter: ComponentManifest = {
  tag: 'pt-scatter',
  title: 'Scatter chart',
  description: 'How two measures relate, one point per row (spend against sales per campaign). size makes bubbles; series colours points by group. It draws up to 3,000 points and says how many there were. x-line and y-line draw lines across (at a value, the median or the mean) that split the points in four.',
  attributes: {
    data: dataAttr('one row per point'),
    x: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Numeric column on the horizontal axis.',
    },
    y: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Numeric column on the vertical axis.',
    },
    label: {
      type: 'column',
      of: 'data',
      description: 'Column naming each point, shown on hover.',
    },
    series: {
      type: 'column',
      of: 'data',
      description: 'Column whose values colour the points, with a legend (eight at most; the rest together).',
    },
    size: {
      type: 'column',
      of: 'data',
      description: 'Numeric column for the size of each point (bubbles).',
    },
    format: {
      type: 'format',
      description: 'How to show y.',
    },
    'x-format': {
      type: 'format',
      description: 'How to show x. Default: format.',
    },
    'size-format': {
      type: 'format',
      description: 'How to show size on hover.',
    },
    'x-label': {
      type: 'string',
      description: 'Name of the horizontal axis. Default: the column.',
    },
    'y-label': {
      type: 'string',
      description: 'Name of the vertical axis. Default: the column.',
    },
    'size-label': {
      type: 'string',
      description: 'Name of size on hover.',
    },
    title: titleAttr('chart'),
    height: heightAttr({ min: 160, max: 800, default: 320 }),
    'x-line': {
      type: 'string',
      description: 'A dashed line across at this value of x: a number, median or mean. With y-line, the points are split in four.',
    },
    'y-line': {
      type: 'string',
      description: 'A dashed line across at this value of y: a number, median or mean.',
    },
  },
  example: '<pt-scatter data="campaigns" x="spend" y="sales" label="campaign" size="leads" x-format="money0" format="int" x-label="Spend" y-label="Sales"></pt-scatter>',
};
