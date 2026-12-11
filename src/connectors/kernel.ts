import { UserError } from '../errors.js';
import { cancelled, Gate, notAnswering, silenceFor } from './pool.js';
import { RESULT_BYTES, type ColumnInfo, type ConnectionSettings, type Connector, type ConnectorContext, type QueryOptions, type QueryResult, type SqlDialect, type TableInfo } from './types.js';

/**
 * What every connection to a database does the same way, written once: the
 * queries a connection runs at once (here, and across every server process),
 * a database that stopped answering told at once, the time limit and what is
 * said when it passes or the caller gives up, and the rows and bytes kept.
 * A driver knows only its database: how values are bound, how one statement
 * runs and is stopped, how its rows and errors read (DATA-1).
 */


/** Said when a query ran past the connection's time limit. */
export const tookTooLong = (timeoutMs: number) => {
  const seconds = Math.round(timeoutMs / 1000);
  return new UserError(`The query took longer than ${seconds} s and was stopped. Filter by date, aggregate more or read fewer columns.`, 'invalid', 'query.too_long', {
    p1: seconds,
  });
};

/** A driver throws it when the server let a statement end at its own time limit with a result (MySQL's SLEEP returns a row). */
export class TimeUp extends Error {
  constructor() {
    super('time up');
  }
}

/** Errors that mean nothing answered at that address: no server, no route, a dropped connection. */
const UNREACHABLE = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNRESET|EPIPE|socket hang up|Connection terminated|Connection lost/i;

export function isUnreachable(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: unknown } | null)?.code;
  return UNREACHABLE.test(message) || (typeof code === 'string' && UNREACHABLE.test(code));
}

/** The words for a server that could not be reached, whatever the database. */
export const cannotReach = (err: unknown) => {
  const why = (err instanceof Error ? err.message : String(err)).slice(0, 200);
  return new UserError(`Cannot reach the database server (${why}). Check the address, the network or the VPN.`, 'invalid', 'connection.unreachable', { p1: why });
};

/** Binary as the platform shows it: its first 64 bytes in hex. */
export const hexOf = (v: Uint8Array) => `0x${Buffer.from(v.subarray(0, 64)).toString('hex')}${v.length > 64 ? '…' : ''}`;

/**
 * A value made safe to keep and send as JSON, whatever the driver left: big integers as numbers when exact (text
 * otherwise), binary as hex, a date as its ISO text, a number that is not finite as nothing. Lists and objects stay
 * as the driver gave them (each database's own choice).
 */
export function jsonSafe(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (v instanceof Uint8Array) return hexOf(v);
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  return v;
}

/** How one statement is run: within what, and told what. */
export interface RunControl {
  /** The connection's time limit for the statement, for the server's own limit. */
  timeoutMs: number;
  /** Rows the platform keeps at most (one more tells it the answer was cut), and their bytes as JSON. */
  maxRows: number;
  maxBytes: number;
  /** Aborts when the caller gives up or the time limit (and a grace) passed: the driver stops the statement then. */
  signal: AbortSignal;
  /** A person wrote it: the driver checks it against how its server reads it, when it can. */
  checked: boolean;
  /**
   * The server answered (anything, an error too), or a silence from it would not mean it is down (it sets no
   * limit of its own). A statement that never said so by its time limit counts toward "not answering".
   */
  heard(): void;
  /** A further statement of the same query starts (the query after its check): its own time limit starts now. */
  next(): void;
}

/** Where a statement's answer goes: its columns once, then its rows; a row the platform does not keep stops the read (false). */
export interface RowSink {
  columns(columns: ColumnInfo[]): void;
  /** weight: its size as the server wrote it, when the driver has it; JSON otherwise. */
  row(values: unknown[], weight?: number): boolean;
}

/** A database's lists, read with SQL. Its placeholders are {databases:Array(String)}, {database:String} and {table:String}. */
export interface CatalogSql {
  /** One column: the name. */
  databases: string;
  /** Database, name, engine, rows (or null), comment. */
  tables: string;
  /** Name, type, comment. */
  columns: string;
}

/** A database's lists, asked from the driver directly (a plugin's). */
export interface CatalogCalls {
  databases(signal: AbortSignal): Promise<string[]>;
  tables(databases: readonly string[], signal: AbortSignal): Promise<TableInfo[]>;
  columns(database: string, table: string, signal: AbortSignal): Promise<ColumnInfo[]>;
}

export interface Driver<S = unknown> {
  dialect: SqlDialect;
  /** The SQL with its {name:Type} placeholders written the driver's way, and the values. */
  bind(sql: string, params: Record<string, unknown>): S;
  /** Runs one read statement, its answer to the sink. Throws the server's error as it came (explain says it). */
  run(statement: S, control: RunControl, sink: RowSink): Promise<void>;
  catalog: { sql: CatalogSql } | { calls: CatalogCalls };
  /** A table's first rows: the query that reads them, or a read without a query (sample). */
  sampleQuery(database: string, table: string, rows: number): { sql: string; params?: Record<string, unknown> };
  /** Reads them without a query when the database can; false when it cannot, and the query reads them. */
  sample?(database: string, table: string, rows: number, control: RunControl, sink: RowSink): Promise<boolean>;
  /** Its sample query is checked as a query a person wrote: a view in a schema it may read can read past it (PostgreSQL's plan shows that). */
  checkSamples?: boolean;
  /** An error as the person and the assistant can act on it. */
  explain(err: unknown): Error;
  /** Statements one query sends (a check first, then the query): the time it may hold its turn. Default 1. */
  statements?(checked: boolean): number;
  /** How long past the time limit the statement is stopped from here, and how long a stopped one is waited for. */
  graceMs?: number;
  settleMs?: number;
  close(): Promise<void>;
}

/** Rows of the lists read at most. */
const CATALOG_ROWS = 100_000;

/** The connector of a connection: its driver, held to the connection's limits. */
export function guarded<S>(driver: Driver<S>, settings: ConnectionSettings, context: ConnectorContext = {}): Connector {
  const gate = context.gate ?? new Gate(settings.maxConcurrent);
  const silence = context.silence ?? silenceFor(settings.timeoutMs);
  const graceMs = driver.graceMs ?? 2_000;
  const settleMs = driver.settleMs ?? 2_000;

  /**
   * With slots shared by every server process, a query also takes one of the connection's there, for as long as its
   * statements may take. It waits for one only as long as is left of its wait (waitUntil): its turn here came first.
   */
  const slotted = <T>(statements: number, options: QueryOptions, waitUntil: number, fn: () => Promise<T>): Promise<T> =>
    context.slots && context.connectionId
      ? context.slots.run(
          context.connectionId,
          {
            size: settings.maxConcurrent,
            holdMs: statements * (options.timeoutMs + graceMs),
            waitMs: Math.max(0, waitUntil - Date.now()),
            signal: options.signal,
          },
          fn,
        )
      : fn();

  /**
   * One piece of work against the database, within the limits: its turn here and across processes, the time limit
   * (stopped from here a grace after it), the caller giving up, and the database not answering.
   */
  async function guard<T>(options: QueryOptions, checked: boolean, work: (control: RunControl) => Promise<T>): Promise<T> {
    // While the database is not answering, said at once: no turn taken, no time waited.
    silence.check();
    const statements = driver.statements?.(checked) ?? 1;
    // Waiting for its turn, here and then across processes, takes one time limit at most in all; the run has its own.
    const waitUntil = Date.now() + options.timeoutMs;
    return gate.run(
      () =>
        slotted(statements, options, waitUntil, async () => {
          // Others in the queue may have learned meanwhile that it is not answering.
          silence.check();
          if (options.signal?.aborted) throw cancelled();
          const stop = new AbortController();
          let timedOut = false;
          let heard = false;
          // Each statement has the time limit, and a grace after it, before it is stopped from here.
          const expire = () => {
            timedOut = true;
            stop.abort();
          };
          let timer = setTimeout(expire, options.timeoutMs + graceMs);
          const leave = () => stop.abort();
          options.signal?.addEventListener('abort', leave, { once: true });
          const control: RunControl = {
            timeoutMs: options.timeoutMs,
            maxRows: options.maxRows,
            maxBytes: options.maxBytes ?? RESULT_BYTES.dashboard,
            signal: stop.signal,
            checked,
            heard: () => {
              heard = true;
            },
            next: () => {
              if (timedOut || stop.signal.aborted) return;
              clearTimeout(timer);
              timer = setTimeout(expire, options.timeoutMs + graceMs);
            },
          };
          // A driver stopped from here has a moment to settle (its statement killed, its connection given back); one
          // that does not answer by then is left behind.
          let abandon: (() => void) | undefined;
          const abandoned = new Promise<never>((_, reject) => {
            const off = () => setTimeout(() => reject(new Error('abandoned')), settleMs).unref();
            if (stop.signal.aborted) off();
            else stop.signal.addEventListener('abort', off, { once: true });
            abandon = () => stop.signal.removeEventListener('abort', off);
          });
          abandoned.catch(() => undefined);
          const running = work(control);
          running.catch(() => undefined);
          try {
            const result = await Promise.race([running, abandoned]);
            // A stopped statement may still end with a result: it was stopped all the same.
            if (options.signal?.aborted) throw cancelled();
            if (timedOut) throw tookTooLong(options.timeoutMs);
            silence.answered();
            return result;
          } catch (err) {
            if (options.signal?.aborted) throw cancelled();
            if (timedOut) {
              // A server that limits the statement's time stops it itself and says so: when not even that came, it is not answering.
              if (!heard) {
                silence.missed();
                throw notAnswering(Math.round(silence.forMs / 1000));
              }
              throw tookTooLong(options.timeoutMs);
            }
            if (err instanceof TimeUp) throw tookTooLong(options.timeoutMs);
            if (isUnreachable(err)) silence.missed();
            else if (heard) silence.answered();
            throw driver.explain(err);
          } finally {
            clearTimeout(timer);
            abandon?.();
            options.signal?.removeEventListener('abort', leave);
          }
        }),
      options.signal,
      options.timeoutMs,
      options.lane,
    );
  }

  /** A statement's answer, kept within the rows and bytes asked. */
  function collect(control: RunControl): { sink: RowSink; result: (started: number) => QueryResult } {
    let columns: ColumnInfo[] = [];
    const rows: unknown[][] = [];
    let bytes = 0;
    let truncated = false;
    const sink: RowSink = {
      columns(c) {
        columns = c.map((col) => ({ name: String(col.name), type: String(col.type ?? 'String'), ...(col.comment ? { comment: col.comment } : {}) }));
      },
      row(values, weight) {
        if (truncated) return false;
        if (rows.length >= control.maxRows) {
          truncated = true;
          return false;
        }
        const clean = values.slice(0, columns.length || values.length).map(jsonSafe);
        bytes += weight ?? JSON.stringify(clean).length;
        if (bytes > control.maxBytes) {
          truncated = true;
          return false;
        }
        rows.push(clean);
        return true;
      },
    };
    return { sink, result: (started) => ({ columns, rows, truncated, elapsedMs: Math.round(performance.now() - started) }) };
  }

  function run(sql: string, options: QueryOptions, checked: boolean): Promise<QueryResult> {
    const statement = driver.bind(sql, options.params ?? {});
    return guard(options, checked, async (control) => {
      const { sink, result } = collect(control);
      const started = performance.now();
      await driver.run(statement, control, sink);
      return result(started);
    });
  }

  const internal = (sql: string, params: Record<string, unknown> = {}) => run(sql, { params, maxRows: CATALOG_ROWS, timeoutMs: settings.timeoutMs }, false);
  const calls = 'calls' in driver.catalog ? driver.catalog.calls : null;
  const catalogSql = 'sql' in driver.catalog ? driver.catalog.sql : null;
  // A driver asked directly sets no time limit of its own: past the connection's, it took too long.
  const asked = <T>(fn: (signal: AbortSignal) => Promise<T>) =>
    guard({ maxRows: CATALOG_ROWS, timeoutMs: settings.timeoutMs }, false, (control) => {
      control.heard();
      return fn(control.signal);
    });

  return {
    dialect: driver.dialect,
    async listDatabases() {
      if (calls) return (await asked((signal) => calls.databases(signal))).map(String);
      return (await internal(catalogSql!.databases)).rows.map((row) => String(row[0]));
    },
    async listTables(databases) {
      if (!databases.length) return [];
      if (calls) {
        return (await asked((signal) => calls.tables(databases, signal))).map((t) => ({
          database: String(t.database),
          name: String(t.name),
          engine: t.engine ?? '',
          rows: typeof t.rows === 'number' ? t.rows : null,
          comment: t.comment ?? '',
        }));
      }
      const r = await internal(catalogSql!.tables, { databases: [...databases] });
      return r.rows.map(([database, name, engine, rows, comment]) => ({
        database: String(database),
        name: String(name),
        engine: String(engine),
        rows: rows === null || rows === undefined ? null : Number(rows),
        comment: String(comment ?? ''),
      }));
    },
    async describeTable(database, table) {
      if (calls) {
        return (await asked((signal) => calls.columns(database, table, signal))).map((col) => ({
          name: String(col.name),
          type: String(col.type ?? 'String'),
          ...(col.comment ? { comment: String(col.comment) } : {}),
        }));
      }
      const r = await internal(catalogSql!.columns, { database, table });
      return r.rows.map(([name, type, comment]) => ({ name: String(name), type: String(type), ...(comment ? { comment: String(comment) } : {}) }));
    },
    sampleRows(database, table, n, options = {}) {
      const limit = Math.max(0, Math.floor(n));
      const base: QueryOptions = {
        maxRows: limit,
        timeoutMs: settings.timeoutMs,
        ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      };
      // Read without a query when the database can (BigQuery bills a query of the whole table).
      if (driver.sample) {
        return guard(base, false, async (control) => {
          const { sink, result } = collect(control);
          const started = performance.now();
          if (await driver.sample!(database, table, limit, control, sink)) return result(started);
          const q = driver.sampleQuery(database, table, limit);
          await driver.run(driver.bind(q.sql, q.params ?? {}), control, sink);
          return result(started);
        });
      }
      const q = driver.sampleQuery(database, table, limit);
      return run(q.sql, { ...base, ...(q.params ? { params: q.params } : {}) }, driver.checkSamples ?? false);
    },
    // Never more rows than the connection allows, whatever was asked.
    query: (sql, options) => run(sql, { ...options, maxRows: Math.min(options.maxRows, settings.maxRows) }, true),
    // An export: each row passed on as it comes, within the same turn, time limit, rows and bytes.
    stream(sql, options, out) {
      const statement = driver.bind(sql, options.params ?? {});
      return guard({ ...options, maxRows: Math.min(options.maxRows, settings.maxRows) }, true, async (control) => {
        let rows = 0;
        let bytes = 0;
        let width = 0;
        let truncated = false;
        const started = performance.now();
        await driver.run(statement, control, {
          columns(c) {
            const columns = c.map((col) => ({ name: String(col.name), type: String(col.type ?? 'String') }));
            width = columns.length;
            out.columns(columns);
          },
          row(values, weight) {
            if (truncated) return false;
            if (rows >= control.maxRows) {
              truncated = true;
              return false;
            }
            const clean = values.slice(0, width || values.length).map(jsonSafe);
            bytes += weight ?? JSON.stringify(clean).length;
            if (bytes > control.maxBytes) {
              truncated = true;
              return false;
            }
            rows += 1;
            out.row(clean);
            return true;
          },
        });
        return { rows, truncated, elapsedMs: Math.round(performance.now() - started) };
      });
    },
    close: () => driver.close(),
  };
}
