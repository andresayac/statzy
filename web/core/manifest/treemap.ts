import { dataAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const treemap: ComponentManifest = {
  tag: 'pt-treemap',
  title: 'Treemap',
  description: 'How a total splits: one rectangle per group, its area its share. With parent, groups nest in their parent (category > product). For many parts, where bars would be too many; only groups with a positive total have an area, and the chart says how many it leaves out.',
  attributes: {
    data: dataAttr('one row per group (or per group and parent)'),
    group: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the name of each rectangle.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the amount: the area. Rows of the same group add up.',
    },
    parent: {
      type: 'column',
      of: 'data',
      description: 'Column with the larger group each one belongs to: a second level.',
    },
    format: {
      type: 'format',
      description: 'How to show the amounts.',
    },
    limit: {
      type: 'number',
      default: 30,
      min: 2,
      max: 200,
      description: 'Rectangles at most (per parent); the smallest go together into "Other".',
    },
    title: titleAttr('chart'),
    height: heightAttr({ min: 160, max: 800, default: 280 }),
  },
  example: '<pt-treemap data="sales_by_product" parent="category" group="product" value="revenue" format="money0" title="Revenue by product"></pt-treemap>',
};
