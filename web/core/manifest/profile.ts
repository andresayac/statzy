import { dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const profile: ComponentManifest = {
  tag: 'pt-profile',
  title: 'Profile cards',
  description: 'One card per row for a person, client or store: its initials in a circle, its name, a line under it and a few facts with their labels. For a team, top clients or a store sheet; keep personal data out (no phones or emails).',
  attributes: {
    data: dataAttr('one row per card'),
    name: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the name on each card.',
    },
    subtitle: {
      type: 'column',
      of: 'data',
      description: 'Column with the line under the name (role, city, segment).',
    },
    fields: {
      type: 'columns',
      of: 'data',
      description: 'Columns shown as facts on each card, comma separated.',
    },
    headers: {
      type: 'string',
      description: 'Labels of the fields, in the same order, comma separated. Default: the column names.',
    },
    formats: {
      type: 'string',
      syntax: 'column-formats',
      description: 'Formats of the fields as column:format pairs, e.g. "revenue:money0, conversion:ratio".',
    },
    limit: {
      type: 'number',
      default: 12,
      min: 1,
      max: 60,
      description: 'Cards at most, in the order of the rows.',
    },
    title: titleAttr('cards'),
  },
  example: '<pt-profile data="top_agents" name="agent" subtitle="team" fields="sales, conversion" headers="Sales, Conversion" formats="conversion:ratio" limit="6"></pt-profile>',
};
