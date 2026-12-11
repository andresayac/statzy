import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deleteInBatches, openDb } from '../src/db.js';
import { sweep } from '../src/housekeeping.js';
import { loadMigrations } from '../src/migrations.js';
import { admin, droppable, runPrefix, startRun, TEST_DATABASE, withDatabase } from './support/pg.js';

/**
 * What only a PostgreSQL server with several connections shows: run with
 * PLATFORM_TEST_DATABASE set (docs/development.md); skipped otherwise.
 */

const empty = async () => {
  const name = `${runPrefix()}${randomBytes(6).toString('hex')}`;
  await admin((q) => q(`CREATE DATABASE "${name}"`));
  return { url: withDatabase(TEST_DATABASE!, name), drop: () => admin((q) => q(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)) };
};

describe('the databases of a test run', () => {
  it('are its own: a run drops them and those a run left a day ago, never another run’s or a name that only looks alike', () => {
    const before = process.env['PLATFORM_TEST_RUN'];
    try {
      const now = Date.UTC(2026, 11, 10, 12);
      const run = startRun(now);
      const at = (ms: number) => Math.floor(ms / 1000).toString(36);
      expect(runPrefix()).toBe(`pt_${run}_`);
      expect(droppable(`pt_${run}_template`, now)).toBe(true);
      expect(droppable(`pt_${run}_0a1b2c3d4e5f`, now)).toBe(true);
      // Another run on the same server (another checkout), begun an hour ago: still running.
      expect(droppable(`pt_${at(now - 3_600_000)}_abcdef_template`, now)).toBe(false);
      // One begun two days ago stopped halfway.
      expect(droppable(`pt_${at(now - 48 * 3_600_000)}_abcdef_0a1b2c`, now)).toBe(true);
      // Names that are no run's: LIKE 'pt_%' would have listed the first, and every one was dropped.
      for (const other of ['ptx_data', 'pt_template', 'pt_sales', 'pt2_reports']) expect(droppable(other, now)).toBe(false);
    } finally {
      if (before === undefined) delete process.env['PLATFORM_TEST_RUN'];
      else process.env['PLATFORM_TEST_RUN'] = before;
    }
  });
});

describe.skipIf(!TEST_DATABASE)('on a PostgreSQL server', () => {
  it('migrates once when two processes start on a new database at the same time', async () => {
    const fresh = await empty();
    try {
      const [a, b] = await Promise.all([openDb({ url: fresh.url }), openDb({ url: fresh.url })]);
      const rows = await a.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version');
      expect(rows.map((r) => r.version)).toEqual((await loadMigrations()).map((m) => m.version));
      await a.close();
      await b.close();
    } finally {
      await fresh.drop();
    }
  });

  it('sweeps a backlog a batch at a time', async () => {
    const fresh = await empty();
    const db = await openDb({ url: fresh.url });
    try {
      const backlog = (n: number) =>
        db.query(`INSERT INTO rate_limits (key_hash, window_start, window_end, count)
                  SELECT 'backlog-' || i, now() - interval '2 hours', now() - interval '1 hour', 1 FROM generate_series(1, ${n}) i`);
      await backlog(12);
      expect(await deleteInBatches(db, 'rate_limits', 'SELECT ctid FROM rate_limits', 5)).toBe(12);
      await backlog(3);
      expect(await sweep(db)).toMatchObject({ rate_limits: 3, conversations: 0, query_log: 0, audit_log: 0, dashboard_opens: 0 });
    } finally {
      await db.close();
      await fresh.drop();
    }
  });

  it('keeps working after a connection dies in the middle of a transaction', async () => {
    const fresh = await empty();
    const db = await openDb({ url: fresh.url });
    try {
      await expect(
        db.transaction(async (tx) => {
          const [me] = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          await admin((q) => q(`SELECT pg_terminate_backend(${me!.pid})`));
          await tx.query('SELECT 1');
        }),
      ).rejects.toThrow();
      // The broken connection left the pool; the next ones work.
      expect(await db.query<{ n: number }>('SELECT 1 AS n')).toEqual([{ n: 1 }]);
      await db.transaction(async (tx) => {
        expect(await tx.query<{ n: number }>('SELECT 2 AS n')).toEqual([{ n: 2 }]);
      });
    } finally {
      await db.close();
      await fresh.drop();
    }
  });
});
