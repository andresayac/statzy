import { dataAttr, heightAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const sankey: ComponentManifest = {
  tag: 'pt-sankey',
  title: 'Flow between stages',
  description: 'How volume flows from one stage to the next (lead source to status to outcome), as bands as wide as each flow. One row per flow: from, to and how much. Stages must not flow back to an earlier one.',
  attributes: {
    data: dataAttr('one row per flow'),
    from: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the stage the flow leaves.',
    },
    to: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the stage it reaches. Name stages so each appears once (e.g. "Status: lost").',
    },
    value: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with how much flows.',
    },
    format: {
      type: 'format',
      description: 'How to show the amounts.',
    },
    title: titleAttr('chart'),
    height: heightAttr({ min: 160, max: 800, default: 320 }),
  },
  example: '<pt-sankey data="lead_flows" from="source" to="target" value="leads" title="From source to outcome" height="360"></pt-sankey>',
};
