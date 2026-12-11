import { randomUUID } from 'node:crypto';
import type { Principal } from './auth.js';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import { EVENT_DAYS_MAX, EVENT_KINDS, EVENT_LABEL_MAX, type CalendarEvent, type EventKind, type TeamEvent } from './shared/api/events.js';

export { EVENT_KINDS, type CalendarEvent, type EventKind, type TeamEvent } from './shared/api/events.js';

/**
 * A team's calendar (FEAT-13): what happened on a day, or over some days (a
 * launch, an incident, a campaign, a holiday, a note), written once by an
 * editor or a lead. Time charts that ask for it mark those days for the
 * team's members (never through a share link or an embed: the notes are the
 * team's own), and the assistant reads it before it explains a change, so the
 * first question about a spike, "what happened that day", has an answer.
 */

/** Events a list gives at most: a page draws a year or two of them. */
export const MAX_LISTED = 500;
/** Events a team keeps at most. */
export const MAX_EVENTS = 5_000;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A day written as YYYY-MM-DD that exists; else null. */
export function dayOf(value: unknown): string | null {
  if (typeof value !== 'string' || !DAY.test(value.trim())) return null;
  const text = value.trim();
  const d = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(text) ? text : null;
}

const iso = (v: string | Date | null): string | null => (v === null ? null : typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));

/** An event as people wrote it, checked: its days, its words, its kind. */
function eventOf(input: { day?: unknown; end_day?: unknown; label?: unknown; kind?: unknown }): TeamEvent {
  const day = dayOf(input.day);
  if (!day) throw new UserError('Give the day as YYYY-MM-DD.', 'invalid', 'event.bad_day');
  const end = input.end_day === undefined || input.end_day === null || input.end_day === '' ? null : dayOf(input.end_day);
  if (end === null && input.end_day !== undefined && input.end_day !== null && input.end_day !== '') {
    throw new UserError('Give the last day as YYYY-MM-DD.', 'invalid', 'event.bad_day');
  }
  if (end !== null && (end < day || (Date.parse(end) - Date.parse(day)) / 86_400_000 > EVENT_DAYS_MAX)) {
    throw new UserError(`The last day comes after the first, at most ${EVENT_DAYS_MAX} days later.`, 'invalid', 'event.bad_end', { p1: EVENT_DAYS_MAX });
  }
  const label = typeof input.label === 'string' ? input.label.replace(/\s+/g, ' ').trim() : '';
  if (!label || label.length > EVENT_LABEL_MAX) {
    throw new UserError(`Say what happened in up to ${EVENT_LABEL_MAX} characters.`, 'invalid', 'event.bad_label', { p1: EVENT_LABEL_MAX });
  }
  const kind = (EVENT_KINDS as readonly unknown[]).includes(input.kind) ? (input.kind as EventKind) : null;
  if (!kind) throw new UserError(`Choose what kind of event it is: ${EVENT_KINDS.join(', ')}.`, 'invalid', 'event.bad_kind', { p1: EVENT_KINDS.join(', ') });
  return { day, end_day: end === day ? null : end, label, kind };
}

function writer(who: Principal) {
  if (who.role === 'viewer') throw new UserError('Viewers read the calendar: an editor or a lead writes it.', 'forbidden', 'event.viewer');
}

/**
 * The team's events that touch a span of days (from and to, both included), in order of their day; at most
 * MAX_LISTED, the latest ones when there are more. kind: only those.
 */
export async function listEvents(db: Db, teamId: string, range: { from?: unknown; to?: unknown; kind?: unknown } = {}): Promise<CalendarEvent[]> {
  const from = range.from === undefined || range.from === '' ? null : dayOf(range.from);
  const to = range.to === undefined || range.to === '' ? null : dayOf(range.to);
  if ((range.from !== undefined && range.from !== '' && !from) || (range.to !== undefined && range.to !== '' && !to)) {
    throw new UserError('Give the days as YYYY-MM-DD.', 'invalid', 'event.bad_day');
  }
  const kind = range.kind === undefined || range.kind === '' ? null : (EVENT_KINDS as readonly unknown[]).includes(range.kind) ? (range.kind as string) : undefined;
  if (kind === undefined) throw new UserError(`Choose what kind of event it is: ${EVENT_KINDS.join(', ')}.`, 'invalid', 'event.bad_kind', { p1: EVENT_KINDS.join(', ') });
  const rows = await db.query<{ id: string; day: string | Date; end_day: string | Date | null; label: string; kind: EventKind; created_by: string | null }>(
    `SELECT * FROM (
       SELECT e.id, e.day, e.end_day, e.label, e.kind, u.name AS created_by FROM team_events e LEFT JOIN users u ON u.id = e.created_by
        WHERE e.team_id = $1 AND ($2::date IS NULL OR COALESCE(e.end_day, e.day) >= $2::date) AND ($3::date IS NULL OR e.day <= $3::date)
          AND ($4::text IS NULL OR e.kind = $4)
        ORDER BY e.day DESC, e.created_at DESC LIMIT ${MAX_LISTED}) x
     ORDER BY x.day, x.label`,
    [teamId, from, to, kind],
  );
  return rows.map((r) => ({ id: r.id, day: iso(r.day)!, end_day: iso(r.end_day), label: r.label, kind: r.kind, created_by: r.created_by }));
}

/** Writes an event in the team's calendar. */
export async function createEvent(db: Db, who: Principal, input: { day?: unknown; end_day?: unknown; label?: unknown; kind?: unknown }): Promise<CalendarEvent> {
  writer(who);
  const e = eventOf(input);
  const [count] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM team_events WHERE team_id = $1', [who.teamId]);
  if ((count?.n ?? 0) >= MAX_EVENTS) {
    throw new UserError(`A team keeps ${MAX_EVENTS.toLocaleString('en-US')} events: delete old ones first.`, 'invalid', 'event.too_many', { p1: MAX_EVENTS });
  }
  const id = randomUUID();
  await db.query('INSERT INTO team_events (id, team_id, day, end_day, label, kind, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
    id,
    who.teamId,
    e.day,
    e.end_day,
    e.label,
    e.kind,
    who.userId,
  ]);
  return { id, ...e, created_by: who.userName };
}

async function own(db: Db, teamId: string, id: string): Promise<void> {
  const found = /^[0-9a-f-]{36}$/i.test(id) ? await db.query('SELECT 1 FROM team_events WHERE team_id = $1 AND id = $2', [teamId, id]) : [];
  if (!found.length) throw new UserError('This event is not in the team’s calendar.', 'not_found', 'event.not_found');
}

/** Changes an event: its days, words or kind. */
export async function updateEvent(db: Db, who: Principal, id: string, input: { day?: unknown; end_day?: unknown; label?: unknown; kind?: unknown }): Promise<CalendarEvent> {
  writer(who);
  await own(db, who.teamId, id);
  const e = eventOf(input);
  await db.query('UPDATE team_events SET day = $3, end_day = $4, label = $5, kind = $6 WHERE team_id = $1 AND id = $2', [who.teamId, id, e.day, e.end_day, e.label, e.kind]);
  return (await listEvents(db, who.teamId, { from: e.day, to: e.end_day ?? e.day })).find((x) => x.id === id)!;
}

/** Takes an event out of the calendar. */
export async function deleteEvent(db: Db, who: Principal, id: string): Promise<void> {
  writer(who);
  await own(db, who.teamId, id);
  await db.query('DELETE FROM team_events WHERE team_id = $1 AND id = $2', [who.teamId, id]);
}

/**
 * The span of days a page shows, from its filters' values: the widest of its date ranges ({ from, to } days), or
 * else the last 400 days and the next 90.
 */
export function spanOf(filters: Record<string, unknown>, today = new Date()): { from: string; to: string } {
  let from: string | null = null;
  let to: string | null = null;
  for (const v of Object.values(filters)) {
    if (!v || typeof v !== 'object') continue;
    const r = v as Record<string, unknown>;
    const a = dayOf(typeof r['from'] === 'string' ? r['from'].slice(0, 10) : undefined);
    const b = dayOf(typeof r['to'] === 'string' ? r['to'].slice(0, 10) : undefined);
    if (!a || !b) continue;
    if (!from || a < from) from = a;
    if (!to || b > to) to = b;
  }
  if (from && to) return { from, to };
  const day = (offset: number) => new Date(today.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
  return { from: day(-400), to: day(90) };
}
