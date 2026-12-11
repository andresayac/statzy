import { principalFor } from './auth.js';
import { log } from './log.js';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import { Workspace, type Services } from './workspace.js';

/**
 * How fresh a dataset's data is: the newest value of the column that dates its
 * rows, read every hour for the datasets someone asked it for, against how
 * often its data should arrive. A nightly load that failed shows as late here
 * before a reader trusts a number three days old. The check reads the dataset
 * as the person who asked for it, through the connection's limits.
 */

export interface Expectation {
  column: string;
  within_hours: number;
  set_by: string;
}

export type HealthStatus = 'ok' | 'late' | 'empty' | 'failed' | 'checking';

export interface Freshness {
  column: string;
  within_hours: number;
  status: HealthStatus | null;
  newest: string | null;
  rows: number | null;
  checked_at: string | null;
  detail: string | null;
}

/** How often a dataset is checked again. */
export const CHECK_EVERY_MS = 60 * 60_000;
/** The hours a dataset's data may be expected within. */
export const WITHIN_HOURS = [1, 2, 6, 12, 24, 48, 72, 168] as const;

/**
 * When a newest value counts up to: a day ('2026-12-08') to its end, a time to
 * itself; read as UTC when it says no zone. Null when it is not a date.
 */
export function newestUntil(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const day = new Date(`${text}T00:00:00Z`);
    return Number.isNaN(day.getTime()) ? null : new Date(day.getTime() + 86_400_000);
  }
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (!m) return null;
  const at = new Date(`${m[1]}T${m[2]}${m[3] ?? 'Z'}`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** What a check found, as a status: late when the newest row is older than expected. */
export function statusOf(newest: unknown, rows: number, withinHours: number, now = new Date()): { status: HealthStatus; detail: string | null } {
  if (!rows) return { status: 'empty', detail: 'The dataset returned no rows.' };
  const until = newestUntil(newest);
  if (!until) return { status: 'failed', detail: `The newest value (${String(newest).slice(0, 40)}) is not a date or a time.` };
  return now.getTime() - until.getTime() > withinHours * 3_600_000 ? { status: 'late', detail: null } : { status: 'ok', detail: null };
}

/** Writes what a check found, for the dataset. */
export async function recordHealth(db: Db, datasetId: string, found: { status: HealthStatus; newest?: string | null; rows?: number | null; detail?: string | null }) {
  await db.query(
    `INSERT INTO dataset_health (dataset_id, checked_at, newest, row_count, status, detail) VALUES ($1, now(), $2, $3, $4, $5)
     ON CONFLICT (dataset_id) DO UPDATE SET checked_at = now(), newest = EXCLUDED.newest, row_count = EXCLUDED.row_count, status = EXCLUDED.status, detail = EXCLUDED.detail`,
    [datasetId, found.newest ?? null, found.rows ?? null, found.status, found.detail?.slice(0, 1000) ?? null],
  );
}

/** Checks the datasets whose hour came: each claimed first, so two server processes never check the same one. */
export async function runDueHealthChecks(services: Services, now = new Date()): Promise<number> {
  const { db } = services;
  const due = await db.query<{ id: string; name: string; team_id: string; expect: Expectation }>(
    `SELECT d.id, d.name, d.team_id, d.expect FROM datasets d LEFT JOIN dataset_health h ON h.dataset_id = d.id
      WHERE d.expect IS NOT NULL AND (h.checked_at IS NULL OR h.checked_at <= $1)
      ORDER BY h.checked_at NULLS FIRST LIMIT 5`,
    [new Date(now.getTime() - CHECK_EVERY_MS)],
  );
  let checked = 0;
  for (const d of due) {
    // Claimed by moving when it was checked: another process that read it as due finds it is not any more. Its status
    // stays, so it turning late is told once.
    const claimed = await db.query(
      `INSERT INTO dataset_health (dataset_id, checked_at, status) VALUES ($1, now(), 'checking')
       ON CONFLICT (dataset_id) DO UPDATE SET checked_at = now()
         WHERE dataset_health.checked_at <= $2 RETURNING dataset_id`,
      [d.id, new Date(now.getTime() - CHECK_EVERY_MS)],
    );
    if (!claimed.length) continue;
    const who = await principalFor(db, d.expect.set_by, d.team_id);
    if (!who) {
      await recordHealth(db, d.id, { status: 'failed', detail: 'Whoever asked for this check is no longer in the team: ask for it again.' });
      continue;
    }
    try {
      await new Workspace(services, who, { lane: 'background' }).checkFreshness(d.name);
    } catch (err) {
      await recordHealth(db, d.id, { status: 'failed', detail: err instanceof UserError || err instanceof Error ? err.message : String(err) });
    }
    checked += 1;
  }
  return checked;
}

/** Looks for datasets to check every few minutes. The timer never keeps the process alive. */
export function startDatasetHealth(services: Services, everyMs = 5 * 60_000): NodeJS.Timeout {
  let running = false;
  const once = async () => {
    if (running) return;
    running = true;
    try {
      await runDueHealthChecks(services);
    } catch (err) {
      log.error('dataset-health', 'The freshness checks failed', err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void once(), everyMs);
  timer.unref();
  return timer;
}
