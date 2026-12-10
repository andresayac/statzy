import { describe, expect, it } from 'vitest';
import { guarded, TimeUp, type Driver, type RowSink, type RunControl } from '../src/connectors/kernel.js';
import type { QuerySlots } from '../src/connectors/slots.js';
import type { ConnectionSettings } from '../src/connectors/types.js';

/*
 * The connector kernel: what every connection does the same way, whatever its database. A fake driver plays the
 * database: it answers rows, hangs, stops when told or not, and the kernel keeps the limits.
 */

type Behaviour = (control: RunControl, sink: RowSink) => Promise<void>;

function fake(behaviour: Behaviour, more: Partial<Driver<string>> = {}): Driver<string> & { runs: number } {
  const driver = {
    runs: 0,
    dialect: 'postgres' as const,
    bind: (sql: string) => sql,
    async run(_sql: string, control: RunControl, sink: RowSink) {
      driver.runs += 1;
      await behaviour(control, sink);
    },
    catalog: { sql: { databases: 'SELECT 1', tables: 'SELECT 1', columns: 'SELECT 1' } },
    sampleQuery: () => ({ sql: 'SELECT 1' }),
    explain: (err: unknown) => (err instanceof Error ? err : new Error(String(err))),
    graceMs: 50,
    settleMs: 50,
    close: async () => undefined,
    ...more,
  };
  return driver;
}

const settings: ConnectionSettings = { url: 'x://y', username: 'u', timeoutMs: 200, maxRows: 1_000, maxConcurrent: 2 };

/** Rows 1..n, one column. */
const rows = (n: number): Behaviour => async (control, sink) => {
  control.heard();
  sink.columns([{ name: 'n', type: 'INTEGER' }]);
  for (let i = 1; i <= n; i++) if (!sink.row([i])) return;
};

/** Never answers until stopped; heard or not. */
const hang = (heard: boolean): Behaviour => (control) =>
  new Promise<void>((_, reject) => {
    if (heard) control.heard();
    control.signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
  });

describe('the connector kernel', () => {
  it('keeps the rows and bytes asked, and the connection’s most, and says when the answer was cut', async () => {
    const conn = guarded(fake(rows(10)), settings);
    expect(await conn.query('q', { maxRows: 20, timeoutMs: 200 })).toMatchObject({ rows: Array.from({ length: 10 }, (_, i) => [i + 1]), truncated: false });
    expect(await conn.query('q', { maxRows: 3, timeoutMs: 200 })).toMatchObject({ rows: [[1], [2], [3]], truncated: true });
    expect(await conn.query('q', { maxRows: 20, maxBytes: 9, timeoutMs: 200 })).toMatchObject({ rows: [[1], [2], [3]], truncated: true });
    const small = guarded(fake(rows(10)), { ...settings, maxRows: 2 });
    expect(await small.query('q', { maxRows: 20, timeoutMs: 200 })).toMatchObject({ rows: [[1], [2]], truncated: true });
  });

  it('streams an export: columns first, each row as it comes, within the same rows, bytes and limits', async () => {
    const conn = guarded(fake(rows(10)), settings);
    const got: unknown[] = [];
    const sink = { columns: (c: unknown) => got.push(['columns', c]), row: (v: unknown[]) => got.push(v) };
    expect(await conn.stream!('q', { maxRows: 20, timeoutMs: 200 }, sink)).toMatchObject({ rows: 10, truncated: false });
    expect(got[0]).toEqual(['columns', [{ name: 'n', type: 'INTEGER' }]]);
    expect(got.slice(1)).toEqual(Array.from({ length: 10 }, (_, i) => [i + 1]));
    got.length = 0;
    expect(await conn.stream!('q', { maxRows: 3, timeoutMs: 200 }, sink)).toMatchObject({ rows: 3, truncated: true });
    expect(got.slice(1)).toEqual([[1], [2], [3]]);
    got.length = 0;
    expect(await conn.stream!('q', { maxRows: 20, maxBytes: 9, timeoutMs: 200 }, sink)).toMatchObject({ rows: 3, truncated: true });
    // Never past the connection's own limit of rows, whatever the export asks.
    const small = guarded(fake(rows(10)), { ...settings, maxRows: 2 });
    expect(await small.stream!('q', { maxRows: 1_000_000, timeoutMs: 200 }, { columns: () => undefined, row: () => undefined })).toMatchObject({ rows: 2, truncated: true });
    // Stopped by the person leaving, like any query.
    const stop = new AbortController();
    const waiting = guarded(fake(hang(true)), settings).stream!('q', { maxRows: 5, timeoutMs: 200, signal: stop.signal }, { columns: () => undefined, row: () => undefined });
    stop.abort();
    await expect(waiting).rejects.toThrow('The query was cancelled.');
  });

  it('makes values safe to keep: big integers, binary, dates', async () => {
    const conn = guarded(
      fake(async (control, sink) => {
        control.heard();
        sink.columns([{ name: 'a', type: 'x' }, { name: 'b', type: 'x' }, { name: 'c', type: 'x' }, { name: 'd', type: 'x' }]);
        sink.row([12n, 2n ** 70n, new Uint8Array([1, 255]), new Date('2026-12-10T10:00:00Z')]);
      }),
      settings,
    );
    expect((await conn.query('q', { maxRows: 5, timeoutMs: 200 })).rows).toEqual([[12, '1180591620717411303424', '0x01ff', '2026-12-10T10:00:00.000Z']]);
  });

  it('stops a statement past its time limit and says so; a server that said nothing at all is not answering, and told at once for a while', async () => {
    const slow = guarded(fake(hang(true)), settings);
    await expect(slow.query('q', { maxRows: 5, timeoutMs: 100 })).rejects.toThrow(/took longer than 0 s and was stopped/);
    const silent = fake(hang(false));
    const conn = guarded(silent, settings);
    await expect(conn.query('q', { maxRows: 5, timeoutMs: 100 })).rejects.toThrow(/not answering/);
    await expect(conn.query('q', { maxRows: 5, timeoutMs: 100 })).rejects.toThrow(/not answering/);
    // Two silences in a row: the next is told without reaching the database.
    const runs = silent.runs;
    const started = performance.now();
    await expect(conn.query('q', { maxRows: 5, timeoutMs: 100 })).rejects.toThrow(/not answering/);
    expect(silent.runs).toBe(runs);
    expect(performance.now() - started).toBeLessThan(50);
  });

  it('says the query was cancelled when its caller gives up, even when the statement still ended', async () => {
    const conn = guarded(fake(hang(true)), settings);
    const caller = new AbortController();
    const asked = conn.query('q', { maxRows: 5, timeoutMs: 5_000, signal: caller.signal });
    setTimeout(() => caller.abort(), 20);
    await expect(asked).rejects.toThrow('The query was cancelled.');
    const late = guarded(
      fake(async (control, sink) => {
        control.heard();
        await new Promise((r) => setTimeout(r, 30));
        sink.columns([{ name: 'n', type: 'INTEGER' }]);
        sink.row([1]);
      }),
      settings,
    );
    const gone = new AbortController();
    const answer = late.query('q', { maxRows: 5, timeoutMs: 5_000, signal: gone.signal });
    gone.abort();
    await expect(answer).rejects.toThrow('The query was cancelled.');
  });

  it('takes a statement the server let end at its own limit as too long (TimeUp)', async () => {
    const conn = guarded(
      fake(async (control) => {
        control.heard();
        throw new TimeUp();
      }),
      settings,
    );
    await expect(conn.query('q', { maxRows: 5, timeoutMs: 1_000 })).rejects.toThrow(/took longer than 1 s/);
  });

  it('does not wait for a driver that does not stop when told, past its moment to settle', async () => {
    const stubborn = guarded(
      fake(async (control) => {
        control.heard();
        await new Promise((r) => setTimeout(r, 2_000));
      }),
      settings,
    );
    const started = performance.now();
    await expect(stubborn.query('q', { maxRows: 5, timeoutMs: 100 })).rejects.toThrow(/took longer/);
    // The time limit, its grace and the moment to settle: not the driver's two seconds.
    expect(performance.now() - started).toBeLessThan(600);
  });

  it('gives a further statement of the same query its own time limit (next)', async () => {
    const conn = guarded(
      fake(async (control, sink) => {
        control.heard();
        await new Promise((r) => setTimeout(r, 120));
        control.next();
        await new Promise((r) => setTimeout(r, 120));
        sink.columns([{ name: 'n', type: 'INTEGER' }]);
        sink.row([1]);
      }),
      settings,
    );
    // Each part under the limit of 100 ms plus 50 of grace; together over it.
    expect((await conn.query('q', { maxRows: 5, timeoutMs: 100 })).rows).toEqual([[1]]);
  });

  it('takes a place among the connection’s queries in every process, for as long as its statements may take', async () => {
    const taken: { id: string; holdMs: number }[] = [];
    const slots = {
      run: async <T>(id: string, request: { holdMs: number }, fn: () => Promise<T>) => {
        taken.push({ id, holdMs: request.holdMs });
        return fn();
      },
    } as unknown as QuerySlots;
    const conn = guarded(fake(rows(1), { statements: (checked) => (checked ? 2 : 1) }), settings, { connectionId: 'c1', slots });
    await conn.query('q', { maxRows: 5, timeoutMs: 200 });
    await conn.listDatabases();
    expect(taken).toEqual([
      { id: 'c1', holdMs: 2 * (200 + 50) },
      { id: 'c1', holdMs: 200 + 50 },
    ]);
  });

  it('reads a database’s lists with its SQL, or asks the driver', async () => {
    const asked: string[] = [];
    const sql = guarded(
      fake(async (control, sink) => {
        control.heard();
        sink.columns([{ name: 'a', type: 'x' }, { name: 'b', type: 'x' }, { name: 'c', type: 'x' }, { name: 'd', type: 'x' }, { name: 'e', type: 'x' }]);
        sink.row(['sales', 'orders', 'table', '12', null]);
      }),
      settings,
    );
    expect(await sql.listTables(['sales'])).toEqual([{ database: 'sales', name: 'orders', engine: 'table', rows: 12, comment: '' }]);
    expect(await sql.listTables([])).toEqual([]);
    const direct = guarded(
      fake(rows(0), {
        catalog: {
          calls: {
            databases: async () => {
              asked.push('databases');
              return ['main'];
            },
            tables: async () => [{ database: 'main', name: 't', engine: '', rows: null, comment: '' }],
            columns: async () => [{ name: 'n', type: 'INTEGER' }],
          },
        },
      }),
      settings,
    );
    expect(await direct.listDatabases()).toEqual(['main']);
    expect(await direct.describeTable('main', 't')).toEqual([{ name: 'n', type: 'INTEGER' }]);
    expect(asked).toEqual(['databases']);
  });
});
