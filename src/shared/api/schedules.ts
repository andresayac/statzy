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
  /** The column with the previous period's value (a key figure's compare): what its change is worked out against. */
  compare?: string | null;
}

/** How unusual a value must be to count, from the fewest false alarms (low) to the most findings (high). */
export const SENSITIVITIES = ['low', 'medium', 'high'] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

/** Which way a change counts: a rise, a fall, or either. */
export const CHANGE_DIRECTIONS = ['up', 'down', 'either'] as const;
export type ChangeDirection = (typeof CHANGE_DIRECTIONS)[number];

/**
 * What a value is compared with to say whether it is unusual: every earlier point, the earlier points of the same
 * day of the week (a weekly rhythm), or the same weekday when the series has enough of them and every point otherwise.
 */
export const UNUSUAL_BY = ['auto', 'weekday', 'all'] as const;
export type UnusualBy = (typeof UNUSUAL_BY)[number];

/** Most figures one watch covers. */
export const MAX_WATCHED = 20;

/** Earlier points an unusual value needs to be told: with fewer, a figure is not checked yet. */
export const MIN_HISTORY = 8;

/** How an alert tells: again at every check while it holds (repeat), and once more when it stops holding (recovery). */
interface Notify {
  repeat: boolean;
  recovery: boolean;
}

/**
 * What makes a delivery an alert: a figure against a threshold, two figures that should match (a reconciliation
 * check), a figure that changed more than a share against its previous period, a value unusual for its series, or a
 * watch over the page's figures (each one's change or unusual value), told in one message.
 */
export type AlertCondition =
  | (Notify & { kind: 'threshold'; figure: FigureRef; op: AlertOperator; value: number })
  /** It holds when the two figures differ by more than the tolerance. */
  | (Notify & { kind: 'match'; figure: FigureRef; other: FigureRef; tolerance: number; unit: 'percent' | 'absolute' })
  /** It holds when the figure moved by percent or more against its previous period (or the point before), that way. */
  | (Notify & { kind: 'change'; figure: FigureRef; direction: ChangeDirection; percent: number })
  /** It holds when the latest point of the figure's series is far from what its earlier points make usual. */
  | (Notify & { kind: 'unusual'; figure: FigureRef; sensitivity: Sensitivity; by: UnusualBy })
  /** It holds when any figure watched is unusual (a series) or changed by percent or more (one with a previous period). */
  | (Notify & { kind: 'watch'; figures: FigureRef[]; sensitivity: Sensitivity; percent: number });

/**
 * mixed_currencies: the rows it adds up are in several currencies, so their sum means nothing (the page says "Mixed
 * currencies"). too_few_points: its series has too short a history to tell what is usual. no_previous: there is no
 * previous value to work a change out against.
 */
export type FigureProblem = 'source_failed' | 'no_column' | 'no_value' | 'mixed_currencies' | 'too_few_points' | 'no_previous';

/** What a check found for one figure of a change, an unusual value or a watch. */
export interface CheckFinding {
  /** Which figure of the condition, by its place. */
  figure: number;
  kind: 'change' | 'unusual';
  /** It is what the condition looks for. */
  fired: boolean;
  /** The value checked, as the figure shows it: the latest point, or the figure. */
  latest: string;
  /** For a change: how much, as the page writes it (▲ 12.3 %), against what, and what that was. */
  change?: string;
  against?: 'previous' | 'point';
  previous?: string;
  /** For an unusual value: the usual value (the median of the points compared) and the range values stay in. */
  usual?: string;
  range?: { low: string; high: string };
  /** Compared with the same weekday only. */
  weekday?: boolean;
  /** The point it is about, by its x (such as 2026-12-10). */
  at?: string | null;
  /** What the team's calendar says about that day, when it says something. */
  events?: string[];
  /** Why it could not be checked. */
  problem?: FigureProblem | null;
  /** For too_few_points: how many earlier points there were, of how many needed. */
  points?: number;
}

/** One check of an alert, for its history: when, and whether its condition held (null: it could not be checked). */
export interface CheckMark {
  at: string;
  holds: boolean | null;
}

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
