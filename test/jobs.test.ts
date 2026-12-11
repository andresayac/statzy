import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db.js';
import { enqueue, jobRuns, requeueStale, runDueJobs, runNextJob, trimJobs, type JobHandler } from '../src/jobs.js';
import { openWorldDb } from './helpers.js';

/**
 * Background jobs: each runs once on one process, within its time limit,
 * retried after a wait when its kind allows, given up past its attempts,
 * back in the queue when its process stopped, and kept as history.
 */

let db: Db;
beforeAll(async () => {
  db = await openWorldDb();
});
afterAll(async () => {
  await db?.close();
});

const subject = '00000000-0000-4000-8000-000000000001';
const handler = (run: JobHandler<null>['run'], over: Partial<JobHandler<null>> = {}): JobHandler<null> => ({
  kind: over.kind ?? 'test',
  concurrency: 2,
  timeoutMs: 1_000,
  maxAttempts: 1,
  backoffMs: () => 0,
  run,
  ...over,
});
const state = async (id: string) => (await db.query<{ state: string; attempt: number; error: string | null }>('SELECT state, attempt, error FROM jobs WHERE id = $1', [id]))[0]!;

describe('background jobs', () => {
  it('run once, even when enqueued twice with the same key or claimed by two processes at once', async () => {
    let runs = 0;
    const h = handler(async () => {
      runs += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true };
    }, { kind: 'once' });
    const id = (await enqueue(db, { kind: 'once', subjectId: subject, dedupeKey: 'once:1' }))!;
    expect(await enqueue(db, { kind: 'once', subjectId: subject, dedupeKey: 'once:1' })).toBeNull();
    const [a, b] = await Promise.all([runDueJobs(db, null, [h]), runDueJobs(db, null, [h])]);
    expect(a + b).toBe(1);
    expect(runs).toBe(1);
    expect(await state(id)).toMatchObject({ state: 'done', attempt: 1 });
    expect((await jobRuns(db, 'once', subject))[0]).toMatchObject({ state: 'done', outcome: { ok: true } });
  });

  it('try again after a wait when their kind allows, and are given up past their attempts', async () => {
    let calls = 0;
    const flaky = handler(
      async () => {
        calls += 1;
        throw new Error(`attempt ${calls} failed`);
      },
      { kind: 'flaky', maxAttempts: 2 },
    );
    const id = (await enqueue(db, { kind: 'flaky' }))!;
    await runDueJobs(db, null, [flaky]);
    // Back in the queue for its second attempt, which runs at once here (no wait).
    expect(calls).toBe(2);
    expect(await state(id)).toMatchObject({ state: 'dead', attempt: 2, error: 'attempt 2 failed' });
    const once = (await enqueue(db, { kind: 'flaky-once' }))!;
    await runDueJobs(db, null, [{ ...flaky, kind: 'flaky-once', maxAttempts: 1 }]);
    expect(await state(once)).toMatchObject({ state: 'failed', attempt: 1 });
  });

  it('take the next job as soon as one ends: a slow one holds only its place', async () => {
    let release!: () => void;
    const order: string[] = [];
    const h = handler(
      async (_s, job) => {
        const name = (job.payload as { name: string }).name;
        order.push(`start ${name}`);
        if (name === 'slow') await new Promise<void>((r) => (release = r));
        order.push(`end ${name}`);
      },
      { kind: 'places' },
    );
    for (const name of ['slow', 'a', 'b', 'c']) await enqueue(db, { kind: 'places', payload: { name } });
    const ran = runDueJobs(db, null, [h]);
    // a, b and c all run while the slow one is still running, on the other place.
    await vi.waitFor(() => expect(order).toContain('end c'));
    expect(order).not.toContain('end slow');
    release();
    expect(await ran).toBe(4);
  });

  it('are stopped at their time limit', async () => {
    const id = (await enqueue(db, { kind: 'slow' }))!;
    await runDueJobs(db, null, [
      handler(
        (_s, _job, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('stopped at its limit')));
          }),
        { kind: 'slow', timeoutMs: 50 },
      ),
    ]);
    expect(await state(id)).toMatchObject({ state: 'failed', error: 'stopped at its limit' });
  });

  it('go back to the queue when their process stops or goes away', async () => {
    const id = (await enqueue(db, { kind: 'orphan' }))!;
    await db.query("UPDATE jobs SET state = 'running', attempt = 1, heartbeat_at = now() - interval '1 hour' WHERE id = $1", [id]);
    expect(await requeueStale(db, () => 3)).toBe(1);
    expect(await state(id)).toMatchObject({ state: 'queued' });
    // A process stopping while it runs one: back in the queue, the attempt not counted.
    const stopping = new AbortController();
    const done = runDueJobs(db, null, [
      handler(
        (_s, _job, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('stopped')));
          }),
        { kind: 'orphan', timeoutMs: 10_000 },
      ),
    ], stopping.signal);
    await new Promise((r) => setTimeout(r, 30));
    stopping.abort();
    await done;
    expect(await state(id)).toMatchObject({ state: 'queued', attempt: 1 });
  });

  it('write their end only while their process still holds them', async () => {
    // This process stalled past two minutes: its job went back to the queue and another process took it.
    const id = (await enqueue(db, { kind: 'taken' }))!;
    await runNextJob(db, null, handler(async (_s, job) => {
      await db.query("UPDATE jobs SET locked_by = 'another-process', attempt = 2 WHERE id = $1", [job.id]);
      return { mine: true };
    }, { kind: 'taken' }));
    expect(await db.query('SELECT state, locked_by, attempt, outcome FROM jobs WHERE id = $1', [id])).toEqual([
      { state: 'running', locked_by: 'another-process', attempt: 2, outcome: null },
    ]);
    // Its failure, too, leaves the other run alone.
    const failed = (await enqueue(db, { kind: 'taken-fails' }))!;
    await runNextJob(db, null, handler(async (_s, job) => {
      await db.query("UPDATE jobs SET locked_by = 'another-process' WHERE id = $1", [job.id]);
      throw new Error('late');
    }, { kind: 'taken-fails' }));
    expect(await state(failed)).toMatchObject({ state: 'running', error: null });
  });

  it('are left to a process whose heartbeat came back after they were found stale', async () => {
    const id = (await enqueue(db, { kind: 'revived' }))!;
    await db.query("UPDATE jobs SET state = 'running', attempt = 1, locked_by = 'slow-process', heartbeat_at = now() - interval '1 hour' WHERE id = $1", [id]);
    // Between finding it stale and requeueing it, its process beats again.
    const racing: Db = {
      ...db,
      query: (async (sql: string, params?: unknown[]) => {
        const rows = await db.query(sql, params);
        if (sql.startsWith('SELECT id, kind, attempt FROM jobs')) await db.query('UPDATE jobs SET heartbeat_at = now() WHERE id = $1', [id]);
        return rows;
      }) as Db['query'],
    };
    expect(await requeueStale(racing, () => 3)).toBe(0);
    expect(await state(id)).toMatchObject({ state: 'running' });
    await db.query("UPDATE jobs SET state = 'done', finished_at = now() WHERE id = $1", [id]);
  });

  it('keep their history 30 days', async () => {
    const id = (await enqueue(db, { kind: 'old' }))!;
    await db.query("UPDATE jobs SET state = 'done', finished_at = now() - interval '31 days' WHERE id = $1", [id]);
    expect(await trimJobs(db)).toBeGreaterThanOrEqual(1);
    expect(await db.query('SELECT 1 FROM jobs WHERE id = $1', [id])).toEqual([]);
  });
});
