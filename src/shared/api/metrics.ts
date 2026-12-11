/**
 * The team's catalog of metrics (src/metrics.ts): named figures said once, as an aggregate of a column of a
 * dataset, that dashboards, answers and alerts mean the same way.
 */

/** How a metric gathers its column's values. Count without a column counts the rows. */
export const METRIC_AGGREGATES = ['sum', 'avg', 'min', 'max', 'count'] as const;
export type MetricAggregate = (typeof METRIC_AGGREGATES)[number];

/**
 * Where it stands: a draft nobody certified, certified by a lead, or certified on an earlier version of its
 * dataset (its query changed since, so a lead should look again).
 */
export type MetricStatus = 'draft' | 'certified' | 'stale';

export interface Metric {
  name: string;
  title: string;
  /** What it means and which rows count, in words. */
  definition: string;
  dataset: string;
  /** Null: the rows are counted. */
  column: string | null;
  aggregate: MetricAggregate;
  /** Only the rows that match, written as a page's condition (status == 'paid'). */
  where: string | null;
  /** How it is shown, such as money:EUR or pct. */
  format: string | null;
  /** Whether a rise is good news, bad news, or neither. */
  better: 'up' | 'down' | null;
  /** Other words people use for it. */
  synonyms: string[];
  status: MetricStatus;
  certified_by: string | null;
  certified_at: string | null;
  /** Drafted by the assistant rather than written by hand. */
  by_assistant: boolean;
  updated_by: string | null;
  updated_at: string;
}

/** A metric as the form writes it. */
export interface MetricInput {
  name: string;
  title: string;
  definition: string;
  dataset: string;
  column: string | null;
  aggregate: MetricAggregate;
  where: string | null;
  format: string | null;
  better: 'up' | 'down' | null;
  synonyms: string[];
}

/** Its value now, with its dataset's defaults: to check a definition before saving it. */
export interface MetricPreview {
  value: number | null;
  /** Rows the dataset gave, and those the condition kept. */
  rows: number;
  kept: number;
  /** The dataset gave more rows than were read: the value covers those read. */
  truncated: boolean;
}
