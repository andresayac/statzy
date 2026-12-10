/** Scheduled deliveries and alerts. */

/** How often a delivery goes out: every day, Monday to Friday, one day a week or one day a month; an alert may be checked every hour. */
export type Frequency = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'monthly';

/** Why a delivery's last run failed. */
export type ScheduleError = 'owner_left' | 'no_access' | 'unpublished' | 'no_recipients' | 'send_failed' | 'data_failed' | 'pdf_failed' | 'figure_failed';

export type Aggregate = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'first' | 'last';

export type AlertOperator = 'above' | 'at_least' | 'below' | 'at_most' | 'equals' | 'not_equals';

/** A figure an alert watches: an aggregate of a column (none: the rows, counted) of one of the dashboard's sources. */
export interface FigureRef {
  source: string;
  column: string | null;
  aggregate: Aggregate;
  /** The page's label, for one of its key figures. */
  label: string | null;
  /** Its format on the page, such as money:EUR. */
  format: string | null;
  /** Rows in the order of this column first (a trend's x). */
  order: string | null;
  /** Only the rows that match, as the page's figure reads them (where="is_total == 0"). */
  where?: string | null;
}

/** What makes a delivery an alert: a figure against a threshold, or two figures that should match (a reconciliation check). */
export type AlertCondition =
  | { kind: 'threshold'; figure: FigureRef; op: AlertOperator; value: number; repeat: boolean; recovery: boolean }
  | { kind: 'match'; figure: FigureRef; other: FigureRef; tolerance: number; unit: 'percent' | 'absolute'; repeat: boolean; recovery: boolean };

/** A figure as a check read it; problem says why it has no value. */
export interface FigureValue {
  label: string | null;
  value: number | null;
  text: string;
  problem: 'source_failed' | 'no_column' | 'no_value' | null;
  missing?: string;
}

/** A condition checked against the data: whether it holds (null: it could not be told), the figures, the threshold as they show it. */
export interface AlertCheck {
  values: FigureValue[];
  holds: boolean | null;
  difference: { text: string; percent: string | null } | null;
  limit: string;
}

/** A scheduled delivery of a dashboard by email. */
export interface Schedule {
  id: string;
  frequency: Frequency;
  /** 1 (Monday) to 7 (Sunday), for weekly. */
  weekday: number | null;
  /** 1 to 28, for monthly. */
  month_day: number | null;
  /** 0 to 23, in the team's time zone. */
  hour: number;
  filters: Record<string, string | string[]>;
  attach_csv: boolean;
  /** The format its data goes in: csv, or one a plugin adds (xlsx). */
  data_format?: string;
  /** The dashboard goes printed as a PDF. */
  attach_pdf: boolean;
  paused: boolean;
  recipients: { email: string; name: string }[];
  /** The team's channels it is also posted to. */
  channels: { id: string; name: string; kind: string }[];
  /** It starts with what changed, in words, written by the assistant from its figures. */
  summary?: boolean;
  /** Addresses outside the team; one whose domain the organization no longer approves is skipped. */
  outside: { email: string; allowed: boolean }[];
  created_by: string;
  mine: boolean;
  can_change: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
  /** checked: an alert was checked and nothing called for an email. */
  last_status: 'sent' | 'failed' | 'checked' | null;
  last_error: ScheduleError | null;
  /** Null for a plain delivery. */
  condition: AlertCondition | null;
  /** An alert's state: what its last check found (null: not checked yet), since when, and when it last went out. */
  alert: { state: 'ok' | 'firing' | null; since: string | null; check: AlertCheck | null; sent_at: string | null } | null;
}

/** A person's own deliveries of a dashboard ("Send it to me") and what making one needs. */
export interface PersonalDeliveries {
  mail: boolean;
  pdf: boolean;
  published: boolean;
  time_zone: string;
  can_create: boolean;
  deliveries: Schedule[];
}

/** A dashboard's deliveries and what scheduling one needs. */
export interface DashboardSchedules {
  /** Email is set up in this installation. */
  mail: boolean;
  /** The server can print the dashboard as a PDF (a browser starts there). */
  pdf: boolean;
  published: boolean;
  time_zone: string;
  can_create: boolean;
  /** Members who see the published version: the people a delivery can go to. */
  audience: { email: string; name: string }[];
  filters: ({ name: string; label: string; type: 'date_range'; default: string } | { name: string; label: string; type: 'list' })[];
  /** The relative periods a delivery may use. */
  presets: string[];
  /** Email domains outside the team a delivery may go to, as the organization approves them; none: members only. */
  outside_domains: string[];
  /** The page's key figures, which an alert can watch. */
  figures: FigureRef[];
  /** Its data sources, for an alert on another figure. */
  sources: { name: string; label: string }[];
  schedules: Schedule[];
  /** The team's channels a delivery may also go to; none where the organization does not allow them. */
  channels: { id: string; name: string; kind: string }[];
  /** A delivery can start with a summary: the organization has a model for scheduled work. */
  summaries?: boolean;
}

export interface ScheduleInput {
  frequency: Frequency;
  weekday?: number | null;
  month_day?: number | null;
  hour: number;
  filters: Record<string, string | string[]>;
  recipients: string[];
  attach_csv: boolean;
  data_format?: string;
  attach_pdf: boolean;
  condition: AlertCondition | null;
  /** The team's channels it is also posted to, by id. */
  channels?: string[];
  /** Start with what changed, in words, written by the assistant from the figures. */
  summary?: boolean;
}

/** What inviting someone returns: the link only when no email was sent. */
export interface Delivery {
  email: string;
  sent: boolean;
  url?: string;
  expires_at: string;
}
