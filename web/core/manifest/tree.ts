import { dataAttr, drillAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const tree: ComponentManifest = {
  tag: 'pt-tree',
  title: 'Breakdown tree',
  description: 'A hierarchy of totals, such as a funnel by levels: each level adds up the ones below. Rows are grouped by the level columns in order; empty values skip that level. Shows the value, its share of the total and of its parent, and a bar. The viewer can fold and unfold levels.',
  attributes: {
    data: dataAttr('at the finest level: one row per combination of level values'),
    levels: {
      type: 'columns',
      of: 'data',
      required: true,
      description: 'Level columns from top to bottom, comma separated.',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column added up at every level.',
    },
    root: {
      type: 'string',
      description: 'Label of the total row at the top. Without it there is no total row.',
    },
    format: {
      type: 'format',
      description: 'How to show the values. Default: num. For money: money or money0 in the page\'s currency, money:EUR for a fixed one, or money:currency to take each row\'s currency from that column. Branches that mix currencies show "Mixed currencies".',
    },
    'open-levels': {
      type: 'number',
      min: 1,
      max: 10,
      description: 'Levels unfolded at first. Default: all.',
    },
    headers: {
      type: 'string',
      description: 'Header texts for level, value, share of total and share of parent, comma separated.',
    },
    title: titleAttr('tree'),
    drill: drillAttr('a count', 'It receives one input per level, named like the level columns, down to the clicked node.'),
  },
  example: '<pt-tree data="levels" levels="stage,status,branch,detail" value="leads" root="All leads" headers="Level,Leads,% of all,% of level"></pt-tree>',
};
