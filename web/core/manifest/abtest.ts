import { dataAttr, titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const abtest: ComponentManifest = {
  tag: 'pt-abtest',
  title: 'A/B test',
  description: "Whether a variant does better than the control, or the difference may be chance: each variant's rate (or mean), its change against the control with its confidence interval drawn against zero, and a sentence per variant on what it means. Counts (visitors and conversions) or means (visitors, mean and its standard deviation, such as revenue per visitor). One row per variant; rows of the same variant add up when they are counts (by day). It writes each variant's counts, rate, change, interval and p value, and what they mean: no key figures or sentences for them are needed beside it.",
  attributes: {
    data: dataAttr('one row per variant (or per variant and day, with counts)'),
    variant: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with the name of each variant.',
    },
    visitors: {
      type: 'column',
      of: 'data',
      required: true,
      description: 'Column with how many were in each variant (visitors, sessions, people sent the email).',
    },
    conversions: {
      type: 'column',
      of: 'data',
      description: 'Column with how many of them converted (signed up, bought, clicked). Use it, or mean and sd.',
    },
    mean: {
      type: 'column',
      of: 'data',
      description: 'Column with the mean of each variant (revenue per visitor, order value), with sd.',
    },
    sd: {
      type: 'column',
      of: 'data',
      description: 'Column with the standard deviation behind each mean (stddevSamp in ClickHouse, stddev_samp in PostgreSQL).',
    },
    control: {
      type: 'string',
      description: 'The variant the others are compared with. Default: the first row.',
    },
    better: {
      type: 'enum',
      values: ['up', 'down'],
      default: 'up',
      description: 'up: a higher rate is better (sign-ups). down: a lower one is (bounces, refunds).',
    },
    confidence: {
      type: 'enum',
      values: ['90', '95', '99'],
      default: '95',
      description: 'How sure an interval is, in percent.',
    },
    show: {
      type: 'enum',
      values: ['lift', 'difference'],
      default: 'lift',
      description: "lift: the change as a share of the control's rate (+12%). difference: in points for rates, in the format for means.",
    },
    format: {
      type: 'format',
      description: 'With mean: how to show the means and their difference.',
    },
    title: titleAttr('it'),
  },
  example: '<pt-abtest data="experiment" variant="variant" visitors="visitors" conversions="signups" title="Sign-up page test"></pt-abtest>',
};
