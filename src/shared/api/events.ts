/** A team's calendar: dated events its time charts mark and its assistant reads. */

export const EVENT_KINDS = ['launch', 'incident', 'campaign', 'holiday', 'note'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Characters an event's label has at most. */
export const EVENT_LABEL_MAX = 80;
/** Days an event lasts at most. */
export const EVENT_DAYS_MAX = 366;

/** An event as a chart draws it: its day (or first day), its last day when it lasts several, its words and kind. */
export interface TeamEvent {
  day: string;
  end_day: string | null;
  label: string;
  kind: EventKind;
}

/** An event as the calendar lists it: who wrote it, and its id to change it. */
export interface CalendarEvent extends TeamEvent {
  id: string;
  created_by: string | null;
}
