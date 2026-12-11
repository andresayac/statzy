import { randomUUID } from 'node:crypto';
import { deleteInBatches, type Db } from './db.js';
import { metrics } from './metrics.js';
import { PROCESS_ID } from './turns.js';

/**
 * Work done in the background, in one table every server process shares: a
 * job is claimed by one process (FOR UPDATE SKIP LOCKED), kept alive by a
 * heartbeat while it runs, stopped at its time limit, retried after a wait
 * when its kind allows, and given up ("dead") past its attempts. A job whose
 * process stopped goes back to the queue once its heartbeat is old. Finished
 * jobs stay 30 days as the history of what ran and how it went.
 *
 * A run writes to its job only while this process still holds it (locked_by):
 * a process that stalled past STALE_MS lost it, and another may be running it.
 * When the process stops (stopJobs), runs in flight are aborted and go back
 * to the queue, and no new one is claimed.
 */

/** Aborted when the process stops: every run in flight is told, and none starts after. */
const processStop = new AbortController();
const inFlight = new Set<Promise<void>>();

/** Stops this process's jobs: runs in flight go back to the queue; waits up to `ms` for them to do so. */
export async function stopJobs(ms: number): Promise<void> {
  processStop.abort();
  if (!inFlight.size) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.allSettled([...inFlight]),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

export interface Job<P = Record<string, unknown>> {
  id: string;
  kind: string;
  subjectId: string | null;
  teamId: string | null;
  payload: P;
  attempt: number;
}

export interface JobHandler<S, P = Record<string, unknown>> {
  kind: string;
  /** Jobs of this kind one process runs at once. */
  concurrency: number;
  timeoutMs: number;
  /** 1: never retried (work that spends or writes, where a second run would do it twice). */
  maxAttempts: number;
  /** The wait before the next attempt. */
  backoffMs(attempt: number): number;
  run(services: S, job: Job<P>, signal: AbortSignal): Promise<Record<string, unknown> | void>;
}

/** A running job whose heartbeat is older than this goes back to the queue: its process stopped. */
export const STALE_MS = 2 * 60_000;
const HEARTBEAT_MS = 20_000;
/** Finished jobs are kept this long. */
export const KEEP_DAYS = 30;

interface Row {
  id: string;
  kind: string;
  subject_id: string | null;
  team_id: string | null;
  payload: Record<string, unknown>;
  attempt: number;
  run_after: string | Date;
}

/** Puts a job in the queue; null when one with the same dedupe key is already there. */
export async function enqueue(
  db: Db,
  input: { kind: string; subjectId?: string | null; teamId?: string | null; payload?: Record<string, unknown>; runAfter?: Date; dedupeKey?: string },
): Promise<string | null> {
  const rows = await db.query<{ id: string }>(
    `INSERT INTO jobs (id, kind, subject_id, team_id, payload, run_after, dedupe_key) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
     ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [randomUUID(), input.kind, input.subjectId ?? null, input.teamId ?? null, JSON.stringify(input.payload ?? {}), input.runAfter ?? new Date(), input.dedupeKey ?? null],
  );
  return rows[0]?.id ?? null;
}

/** Takes up to `limit` due jobs of a kind for this process; another process taking at the same time gets others. */
async function claim(db: Db, kind: string, limit: number): Promise<Row[]> {
  if (limit <= 0) return [];
  return db.query<Row>(
    `UPDATE jobs SET state = 'running', locked_by = $3, heartbeat_at = now(), started_at = now(), attempt = attempt + 1
      WHERE id IN (SELECT id FROM jobs WHERE state = 'queued' AND kind = $1 AND run_after <= now() ORDER BY run_after LIMIT $2 FOR UPDATE SKIP LOCKED)
      RETURNING id, kind, subject_id, team_id, payload, attempt, run_after`,
    [kind, limit, PROCESS_ID],
  );
}

/** Jobs whose process stopped while running them: back to the queue, or given up past their attempts. */
export async function requeueStale(db: Db, maxAttempts: (kind: string) => number): Promise<number> {
  const old = `heartbeat_at < now() - interval '${STALE_MS} milliseconds'`;
  const stale = await db.query<{ id: string; kind: string; attempt: number }>(`SELECT id, kind, attempt FROM jobs WHERE state = 'running' AND ${old}`);
  let requeued = 0;
  for (const j of stale) {
    const dead = j.attempt >= maxAttempts(j.kind);
    // The heartbeat is read again: a process that came back to life since the select keeps its job.
    const rows = await db.query(
      `UPDATE jobs SET state = $2, locked_by = NULL, error = 'Its server process stopped while it ran.', finished_at = CASE WHEN $2 = 'dead' THEN now() END
        WHERE id = $1 AND state = 'running' AND ${old} RETURNING id`,
      [j.id, dead ? 'dead' : 'queued'],
    );
    requeued += rows.length;
  }
  return requeued;
}

async function runOne<S>(db: Db, services: S, handler: JobHandler<S>, row: Row, stopping: AbortSignal | undefined): Promise<void> {
  const started = Date.now();
  metrics.jobLag.observe({ kind: handler.kind }, Math.max(0, (started - new Date(row.run_after).getTime()) / 1000));
  const controller = new AbortController();
  const limit = setTimeout(() => controller.abort(), handler.timeoutMs);
  limit.unref();
  // Stopped by the caller or by the process going away (stopJobs).
  const stop = stopping ? AbortSignal.any([stopping, processStop.signal]) : processStop.signal;
  const onStop = () => controller.abort();
  stop.addEventListener('abort', onStop, { once: true });
  const beat = setInterval(() => {
    db.query("UPDATE jobs SET heartbeat_at = now() WHERE id = $1 AND state = 'running' AND locked_by = $2", [row.id, PROCESS_ID]).catch(() => undefined);
  }, HEARTBEAT_MS);
  beat.unref();
  try {
    const outcome = await handler.run(services, { id: row.id, kind: row.kind, subjectId: row.subject_id, teamId: row.team_id, payload: row.payload, attempt: row.attempt }, controller.signal);
    await db.query("UPDATE jobs SET state = 'done', finished_at = now(), outcome = $2::jsonb, locked_by = NULL WHERE id = $1 AND locked_by = $3", [
      row.id,
      JSON.stringify(outcome ?? {}),
      PROCESS_ID,
    ]);
    metrics.jobs.inc({ kind: handler.kind, outcome: 'done' });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    // Stopped because the process is going away: back to the queue for another one, not a failure.
    if (stop.aborted) {
      await db.query("UPDATE jobs SET state = 'queued', locked_by = NULL, attempt = attempt - 1 WHERE id = $1 AND locked_by = $2", [row.id, PROCESS_ID]);
      return;
    }
    const retry = row.attempt < handler.maxAttempts;
    await db.query("UPDATE jobs SET state = $2, error = $3, locked_by = NULL, run_after = $4, finished_at = CASE WHEN $2 = 'queued' THEN NULL ELSE now() END WHERE id = $1 AND locked_by = $5", [
      row.id,
      retry ? 'queued' : row.attempt > 1 ? 'dead' : 'failed',
      why.slice(0, 2_000),
      new Date(Date.now() + handler.backoffMs(row.attempt)),
      PROCESS_ID,
    ]);
    metrics.jobs.inc({ kind: handler.kind, outcome: retry ? 'retry' : 'failed' });
  } finally {
    clearTimeout(limit);
    clearInterval(beat);
    stop.removeEventListener('abort', onStop);
  }
}

/** Claims one due job of the handler's kind and runs it; false when none was due. */
export async function runNextJob<S>(db: Db, services: S, handler: JobHandler<S>, stopping?: AbortSignal): Promise<boolean> {
  if (processStop.signal.aborted || stopping?.aborted) return false;
  const [row] = await claim(db, handler.kind, 1);
  if (!row) return false;
  const run = runOne(db, services, handler, row, stopping);
  inFlight.add(run);
  try {
    await run;
  } finally {
    inFlight.delete(run);
  }
  return true;
}

/**
 * Runs the due jobs of the given handlers until none is left, each kind up to its concurrency at a time, and waits
 * for them. Each place takes the next job as soon as its own ends: a slow one holds only its place.
 */
export async function runDueJobs<S>(db: Db, services: S, handlers: JobHandler<S>[], stopping?: AbortSignal): Promise<number> {
  await requeueStale(db, (kind) => handlers.find((h) => h.kind === kind)?.maxAttempts ?? 1);
  let ran = 0;
  await Promise.all(
    handlers.flatMap((h) =>
      Array.from({ length: Math.max(1, h.concurrency) }, async () => {
        while (!stopping?.aborted && (await runNextJob(db, services, h, stopping))) ran += 1;
      }),
    ),
  );
  return ran;
}

/** The latest runs of one subject (an extract, a delivery), newest first. */
export async function jobRuns(db: Db, kind: string, subjectId: string, limit = 10) {
  const rows = await db.query<{ state: string; attempt: number; started_at: string | Date | null; finished_at: string | Date | null; error: string | null; outcome: Record<string, unknown> | null }>(
    'SELECT state, attempt, started_at, finished_at, error, outcome FROM jobs WHERE kind = $1 AND subject_id = $2 ORDER BY created_at DESC LIMIT $3',
    [kind, subjectId, limit],
  );
  const iso = (d: string | Date | null) => (d ? new Date(d).toISOString() : null);
  return rows.map((r) => ({ state: r.state, attempt: r.attempt, started_at: iso(r.started_at), finished_at: iso(r.finished_at), error: r.error, outcome: r.outcome }));
}

/** Finished jobs past KEEP_DAYS (housekeeping). */
export async function trimJobs(db: Db): Promise<number> {
  return deleteInBatches(db, 'jobs', `SELECT ctid FROM jobs WHERE state IN ('done', 'failed', 'dead') AND finished_at < now() - make_interval(days => ${KEEP_DAYS})`);
}
