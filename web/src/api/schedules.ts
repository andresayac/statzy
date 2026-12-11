/** Scheduled deliveries and alerts. */
import type { Frequency, FigureRef, AlertCondition, CheckFinding, CheckMark, FigureValue, ScheduleError } from '../../../src/shared/api/schedules';
export type { Aggregate } from '../../../src/shared/template';

export type { Frequency, AlertOperator, FigureRef, AlertCondition, CheckFinding, CheckMark, ChangeDirection, FigureValue, ScheduleError, Sensitivity, UnusualBy } from '../../../src/shared/api/schedules';
export { CHANGE_DIRECTIONS, MAX_WATCHED, MIN_HISTORY, SENSITIVITIES, UNUSUAL_BY } from '../../../src/shared/api/schedules';


/** A condition checked against the data: whether it holds (null: it could not be told), the figures, the threshold as they show it. */
export interface AlertCheck {
  values: FigureValue[];
  holds: boolean | null;
  difference: { text: string; percent: string | null } | null;
  limit: string;
  /** For a change, an unusual value or a watch: what was found for each figure. */
  findings?: CheckFinding[];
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
  alert: { state: 'ok' | 'firing' | null; since: string | null; check: AlertCheck | null; sent_at: string | null; history?: CheckMark[] } | null;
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
