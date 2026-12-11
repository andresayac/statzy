import mysql from 'mysql2/promise';
import type { Connection as CoreConnection, FieldPacket } from 'mysql2';
import { replacePlaceholders } from '../sql-guard.js';
import { UserError } from '../errors.js';
import { guarded, hexOf, TimeUp, type Driver } from './kernel.js';
import { exactDecimal, exactInteger, missingParam, mysqlError, quoteName, tlsMode } from './sql-values.js';
import type { ConnectionSettings, Connector, ConnectorContext } from './types.js';

/**
 * MySQL and MariaDB. The team's databases are the server's databases it may
 * read; unqualified names resolve against the first. Every query runs in a
 * read-only transaction with a time limit, in a session whose SQL mode reads
 * quotes and backslashes the way the read-only checks read them. Rows are
 * streamed and the stream is cut past the limit, so the query keeps its own
 * order (MySQL drops ORDER BY inside a derived table).
 */

/** How long the connection that sends a kill may take to open. */
const KILL_CONNECT_MS = 5_000;

/**
 * The SQL with each {name:Type} written as ?, and the values in order. A list
 * (Array(…)) becomes a comma-separated list where it goes, as in
 * IN ({channels:Array(String)}); an empty one becomes NULL, so IN (NULL)
 * matches nothing instead of failing.
 */
export function bindMysql(sql: string, params: Record<string, unknown> = {}): { text: string; values: unknown[] } {
  const values: unknown[] = [];
  const text = replacePlaceholders(sql, 'mysql', (name, type) => {
    // A placeholder with no value is a mistake (an explicit null is a value): it would match nothing, or everything, unseen.
    if (!Object.hasOwn(params, name) || params[name] === undefined) throw missingParam(name);
    let value = params[name];
    if (/^\s*(Nullable\s*\(\s*)?Array\s*\(/i.test(type)) value = Array.isArray(value) && value.length ? value : [null];
    if (typeof value === 'boolean') value = value ? 1 : 0;
    values.push(value);
    return '?';
  });
  return { text, values };
}

/** Type names the dashboards understand (numbers, dates and times), by MySQL column type. */
const TYPE_NAMES: Record<number, string> = {
  0: 'DECIMAL', 246: 'DECIMAL', 1: 'TINYINT', 2: 'SMALLINT', 3: 'INTEGER', 9: 'INTEGER', 8: 'BIGINT', 4: 'FLOAT', 5: 'DOUBLE',
  7: 'TIMESTAMP', 12: 'DATETIME', 10: 'DATE', 14: 'DATE', 11: 'TIME', 13: 'SMALLINT', 245: 'JSON', 16: 'BIT',
};

/** A value as the platform keeps it: exact numbers from their text, binary as hex, JSON as its text. */
function value(v: unknown, type: number | undefined): unknown {
  if (v === null || v === undefined) return null;
  if (type === 8) return exactInteger(v);
  if (type === 0 || type === 246) return exactDecimal(v);
  if (Buffer.isBuffer(v)) return hexOf(v);
  if (typeof v === 'object' && !(v instanceof Date)) return JSON.stringify(v);
  return v;
}

/** The parts of a mysql:// address, so the user and the password never come from it. */
export function mysqlTarget(url: string): { host: string; port: number; database?: string; ssl?: { rejectUnauthorized: boolean } } {
  const u = new URL(url);
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  const mode = tlsMode(u.searchParams.get('ssl') ?? u.searchParams.get('sslmode'), 'MySQL');
  const ssl = mode === 'encrypt' ? { rejectUnauthorized: false } : mode === 'verify' ? { rejectUnauthorized: true } : undefined;
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || 3306, ...(database ? { database } : {}), ...(ssl ? { ssl } : {}) };
}

/**
 * The modes that change how quotes and backslashes read: ANSI_QUOTES ("…" is a name), NO_BACKSLASH_ESCAPES, and the
 * combinations that set ANSI_QUOTES. The server lists a combination after the modes it sets, so setting its list
 * back without the combination's name would turn ANSI_QUOTES on again.
 */
const UNSAFE_MODES = ['ANSI_QUOTES', 'NO_BACKSLASH_ESCAPES', 'ANSI', 'DB2', 'MAXDB', 'MSSQL', 'ORACLE', 'POSTGRESQL'];

/** The session's SQL mode without them. */
const SAFE_SQL_MODE = `TRIM(BOTH ',' FROM ${UNSAFE_MODES.reduce((sql, mode) => `REPLACE(${sql}, ',${mode},', ',')`, "CONCAT(',', @@SESSION.sql_mode, ',')")})`;

/** A mode the session still has that the checks would read otherwise: it runs nothing then. */
function unsafeMode(mode: string): string | undefined {
  return mode.split(',').find((m) => m === 'ANSI_QUOTES' || m === 'NO_BACKSLASH_ESCAPES');
}

export function createMysqlConnector(settings: ConnectionSettings, password: string, context: ConnectorContext = {}): Connector {
  return guarded(mysqlDriver(settings, password), settings, context);
}

/**
 * The driver: one statement in a read-only transaction with the server's own time limit, in a session whose SQL
 * mode reads quotes and backslashes as the checks do, its rows streamed and the stream cut once the kernel keeps no
 * more. The rest (turns, the time limit from here, rows and bytes kept) is the kernel's.
 */
export function mysqlDriver(settings: ConnectionSettings, password: string): Driver<{ text: string; values: unknown[] }> {
  const where = mysqlTarget(settings.url);
  const databases = settings.databases ?? [];
  const server = { host: where.host, port: where.port, user: settings.username, password, ...(where.ssl ? { ssl: where.ssl } : {}) };
  const pool = mysql.createPool({
    ...server,
    ...(settings.defaultDatabase || databases[0] || where.database ? { database: settings.defaultDatabase || databases[0] || where.database } : {}),
    connectionLimit: Math.max(1, settings.maxConcurrent),
    connectTimeout: 10_000,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    multipleStatements: false,
    charset: 'utf8mb4',
  });
  /** MariaDB limits statements in seconds (max_statement_time); MySQL in milliseconds (max_execution_time). */
  let flavour: Promise<'mysql' | 'mariadb'> | undefined;
  const flavourOf = (conn: mysql.PoolConnection) => {
    flavour ??= conn.query('SELECT VERSION() AS v').then(([rows]) => (/mariadb/i.test(String((rows as { v: string }[])[0]?.v)) ? 'mariadb' : 'mysql'));
    flavour.catch(() => {
      flavour = undefined;
    });
    return flavour;
  };

  /**
   * Stops one statement, from a connection of its own: when people give up on a slow page every
   * connection of the pool is busy, and a kill waiting for one of them would run only after some
   * query ended. `over` says the statement has ended, so a late kill never stops the next query
   * the same connection runs.
   */
  const kill = async (threadId: number, over: () => boolean) => {
    let other: mysql.Connection | undefined;
    try {
      other = await mysql.createConnection({ ...server, connectTimeout: KILL_CONNECT_MS });
      if (!over()) await other.query(`KILL QUERY ${Math.floor(threadId)}`);
    } catch {
      // The statement's own time limit stops it anyway.
    } finally {
      other?.destroy();
    }
  };

  return {
    dialect: 'mysql',
    bind: bindMysql,
    async run({ text, values }, control, sink) {
      const conn = await pool.getConnection();
      control.heard();
      let broken = false;
      let over = false;
      const ended = () => over;
      // Stopped from here (the caller gave up, or past the time limit): the statement is killed, and the
      // connection closed rather than given back with a statement that may still be ending.
      const stop = () => {
        broken = true;
        void kill(conn.threadId, ended);
      };
      if (control.signal.aborted) stop();
      else control.signal.addEventListener('abort', stop, { once: true });
      try {
        const limit =
          (await flavourOf(conn)) === 'mariadb' ? `max_statement_time = ${Math.max(0.001, control.timeoutMs / 1000)}` : `max_execution_time = ${Math.max(1, Math.ceil(control.timeoutMs))}`;
        await conn.query(`SET SESSION sql_mode = ${SAFE_SQL_MODE}, SESSION ${limit}`);
        const [modes] = await conn.query('SELECT @@SESSION.sql_mode AS mode');
        const unsafe = unsafeMode(String((modes as { mode: string }[])[0]?.mode ?? '').toUpperCase());
        if (unsafe) {
          throw new UserError(
            `The MySQL server keeps the ${unsafe} SQL mode on in this session, which changes how quotes and backslashes read: nothing ran. Its administrator turns it off for the platform's user.`,
            'invalid',
            'connection.mysql_sql_mode',
            { p1: unsafe },
          );
        }
        await conn.query('START TRANSACTION READ ONLY');
        const statementStarted = performance.now();
        await new Promise<void>((resolve, reject) => {
          let fields: FieldPacket[] = [];
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            resolve();
          };
          // The connection under the promise wrapper streams rows as events.
          const core = (conn as unknown as { connection: CoreConnection }).connection;
          const q = core.query({ sql: text, values, rowsAsArray: true });
          q.on('fields', (f: FieldPacket[]) => {
            fields = f;
            sink.columns(f.map((field) => ({ name: field.name, type: TYPE_NAMES[field.columnType ?? -1] ?? 'VARCHAR' })));
          });
          q.on('result', (row: unknown) => {
            if (done) return;
            if (!sink.row((row as unknown[]).map((v, i) => value(v, fields[i]?.columnType)))) {
              // Past what is kept: the rest of the result is not read; the connection is closed rather than drained.
              broken = true;
              finish();
              core.destroy();
            }
          });
          q.on('error', (err: Error) => {
            if (done) return;
            done = true;
            reject(err);
          });
          q.on('end', finish);
        });
        // A statement the server stopped at its own limit may still end with a row (BENCHMARK and SLEEP return one):
        // it took too long all the same, and its row is not a result.
        if (performance.now() - statementStarted >= control.timeoutMs) throw new TimeUp();
        if (!broken) await conn.query('ROLLBACK');
      } catch (err) {
        if (!broken) {
          await conn.query('ROLLBACK').catch(() => {
            broken = true;
          });
        }
        throw err;
      } finally {
        over = true;
        control.signal.removeEventListener('abort', stop);
        if (broken) conn.destroy();
        else conn.release();
      }
    },
    catalog: {
      sql: {
        databases: `SELECT SCHEMA_NAME FROM information_schema.SCHEMATA
          WHERE SCHEMA_NAME NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys') ORDER BY 1`,
        tables: `SELECT TABLE_SCHEMA, TABLE_NAME, CASE WHEN TABLE_TYPE = 'VIEW' THEN 'view' ELSE COALESCE(ENGINE, 'table') END, TABLE_ROWS, TABLE_COMMENT
           FROM information_schema.TABLES WHERE TABLE_SCHEMA IN ({databases:Array(String)}) ORDER BY 1, 2`,
        columns: `SELECT COLUMN_NAME, COLUMN_TYPE, COLUMN_COMMENT FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = {database:String} AND TABLE_NAME = {table:String} ORDER BY ORDINAL_POSITION`,
      },
    },
    sampleQuery: (database, table, rows) => ({ sql: `SELECT * FROM ${quoteName(database, 'mysql')}.${quoteName(table, 'mysql')} LIMIT ${Math.max(0, Math.floor(rows))}` }),
    explain: mysqlError,
    async close() {
      await pool.end();
    },
  };
}
