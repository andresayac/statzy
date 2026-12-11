import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { enqueue, runNextJob, stopJobs, type JobHandler } from '../src/jobs.js';
import { openWorldDb } from './helpers.js';

/**
 * A process that stops (SIGTERM) stops its background jobs: a run in flight is aborted and goes back to
 * the queue for another process, its attempt not counted, and nothing new is claimed. In a file of its
 * own: stopping is for the whole process.
 */

let db: Db;
beforeAll(async () => {
  db = await openWorldDb();
});
afterAll(async () => {
  await db?.close();
});

const state = async (id: string) => (await db.query<{ state: string; attempt: number; locked_by: string | null }>('SELECT state, attempt, locked_by FROM jobs WHERE id = $1', [id]))[0]!;

describe('stopping the process', () => {
  it('puts the jobs it runs back in the queue, waits for them, and claims no more', async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const handler: JobHandler<null> = {
      kind: 'long',
      concurrency: 1,
      timeoutMs: 60_000,
      // Never retried: without the stop it would be given up two minutes later.
      maxAttempts: 1,
      backoffMs: () => 0,
      run: (_s, _job, signal) =>
        new Promise((_resolve, reject) => {
          started();
          signal.addEventListener('abort', () => setTimeout(() => reject(new Error('stopped')), 20));
        }),
    };
    const id = (await enqueue(db, { kind: 'long' }))!;
    const run = runNextJob(db, null, handler);
    await running;
    expect(await state(id)).toMatchObject({ state: 'running', attempt: 1 });

    await stopJobs(5_000);
    // stopJobs waited for the run to give its job back.
    expect(await state(id)).toMatchObject({ state: 'queued', attempt: 0, locked_by: null });
    expect(await run).toBe(true);

    // Nothing more is claimed by this process.
    expect(await runNextJob(db, null, handler)).toBe(false);
    expect(await state(id)).toMatchObject({ state: 'queued' });
  });
});
