/**
 * The HTTP API's contract (see access.ts): scheduled deliveries, their alerts
 * and scheduled investigations.
 */

import type { Aggregate } from '../template.js';

export const FREQUENCIES = ['hourly', 'daily', 'weekdays', 'weekly', 'monthly'] as const;
/** How often a delivery goes out: every day, Monday to Friday, one day a week or one day a month; an alert may be checked every hour. */
export type Frequency = (typeof FREQUENCIES)[number];

export const ALERT_OPERATORS = ['above', 'at_least', 'below', 'at_most', 'equals', 'not_equals'] as const;
export type AlertOperator = (typeof ALERT_OPERATORS)[number];

/** A figure of the dashboard's data an alert watches: an aggregate of a column (none: the rows, counted) of one of its sources. */
export interface FigureRef {
  source: string;
  /** Null to count the rows. */
  column: string | null;
  aggregate: Aggregate;
  /** The name people see: the page's label for one of its key figures. */
  label: string | null;
  /** The figure's format on the page, such as money:EUR. */
  format: string | null;
  /** Rows go in the order of this column first (a trend's x), so first and last are the earliest and latest. */
  order: string | null;
  /** Only the rows that match, as the page's figure reads them (where="is_total == 0"); left out by alerts saved before it existed. */
  where?: string | null;
}

/** How an alert tells: again at every check while it holds (repeat), and once more when it stops holding (recovery). */
interface Notify {
  repeat: boolean;
  recovery: boolean;
}

/** What makes a delivery an alert: a figure against a threshold, or two figures that should match (a reconciliation check). */
export type AlertCondition =
  | (Notify & { kind: 'threshold'; figure: FigureRef; op: AlertOperator; value: number })
  /** It holds when the two figures differ by more than the tolerance. */
  | (Notify & { kind: 'match'; figure: FigureRef; other: FigureRef; tolerance: number; unit: 'percent' | 'absolute' });

/** mixed_currencies: the rows it adds up are in several currencies, so their sum means nothing (the page says "Mixed currencies"). */
export type FigureProblem = 'source_failed' | 'no_column' | 'no_value' | 'mixed_currencies';

/** A figure as a check read it; problem says why it has no value. */
export interface FigureValue {
  label: string | null;
  value: number | null;
  /** As the page shows it. */
  text: string;
  problem: FigureProblem | null;
  /** The column that is not there, for no_column. */
  missing?: string;
}

/** Why a delivery's last run failed: the web app says it in the person's language. */
export type ScheduleError = 'owner_left' | 'no_access' | 'unpublished' | 'no_recipients' | 'send_failed' | 'data_failed' | 'pdf_failed' | 'figure_failed' | 'channel_failed' | 'channels_off';

/** Why a scheduled investigation's last run failed. */
export type InvestigationError = 'owner_left' | 'no_ai' | 'no_recipients' | 'budget' | 'no_answer' | 'failed' | 'send_failed';
