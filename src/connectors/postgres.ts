import pg from 'pg';
import { log } from '../log.js';
import { checkPostgresPlan, replacePlaceholders } from '../sql-guard.js';
import { guarded, hexOf, type Driver } from './kernel.js';
import { exactDecimal, exactInteger, missingParam, postgresError, quoteName, tlsMode } from './sql-values.js';
import type { ColumnInfo, ConnectionSettings, Connector, ConnectorContext } from './types.js';

/**
 * PostgreSQL. A connection is to one database; the team's "databases" are the
 * schemas it may read, and unqualified names resolve against them (the search
 * path). Every query runs in a read-only transaction with a time limit; a
 * query a person wrote is planned first (EXPLAIN), and every table and
 * function of the plan must be in the team's schemas (checkPostgresPlan).
 * Rows are read through a cursor, so a query of millions of rows sends only
 * the ones shown, in its own order.
 */

/** The PostgreSQL type of a {name:Type} placeholder, from the types the platform's parameters use. */
export function postgresType(type: string): string {
  const t = type.replace(/\s+/g, '');
  const m = /^([A-Za-z][A-Za-z0-9]*)(?:\((.*)\))?$/.exec(t);
  const name = (m?.[1] ?? '').toLowerCase();
  const args = m?.[2] ?? '';
  if (name === 'nullable' || name === 'lowcardinality') return postgresType(args);
  if (name === 'array') return `${postgresType(args)}[]`;
  if (name === 'date' || name === 'date32') return 'date';
  if (name === 'datetime' || name === 'datetime64' || name === 'timestamp') return 'timestamp';
  if (name === 'bool' || name === 'boolean') return 'boolean';
  if (name === 'uuid') return 'uuid';
  if (/^(float32|float64|float|double|real)$/.test(name)) return 'double precision';
  if (/^decimal/.test(name) || /^(u?int(128|256)|uint64)$/.test(name)) return 'numeric';
  if (/^(u?int(8|16|32|64)|int|integer|bigint|smallint|tinyint)$/.test(name)) return 'bigint';
  return 'text';
}

/** The SQL with each {name:Type} written as $n::type, and the values in that order. */
export function bindPostgres(sql: string, params: Record<string, unknown> = {}): { text: string; values: unknown[] } {
  const order: string[] = [];
  const text = replacePlaceholders(sql, 'postgres', (name, type) => {
    let at = order.indexOf(name);
    if (at < 0) at = order.push(name) - 1;
    return `$${at + 1}::${postgresType(type)}`;
  });
  // A placeholder with no value is a mistake (an explicit null is a value): it would match nothing, or everything, unseen.
  const missing = order.find((n) => !Object.hasOwn(params, n) || params[n] === undefined);
  if (missing !== undefined) throw missingParam(missing);
  return { text, values: order.map((n) => params[n]) };
}

/** Type names the dashboards understand (numbers, dates and times), by PostgreSQL type id. */
/** Rows read by the first FETCH of an answer, and by the largest: each FETCH reads twice as many as the one before. */
const FIRST_BATCH = 1_000;
const LAST_BATCH = 16_000;

const TYPE_NAMES: Record<number, string> = {
  16: 'BOOLEAN', 20: 'BIGINT', 21: 'SMALLINT', 23: 'INTEGER', 26: 'BIGINT', 700: 'REAL', 701: 'DOUBLE', 1700: 'NUMERIC',
  18: 'VARCHAR', 19: 'VARCHAR', 25: 'VARCHAR', 1042: 'VARCHAR', 1043: 'VARCHAR', 2950: 'UUID', 114: 'JSON', 3802: 'JSON',
  1082: 'DATE', 1114: 'TIMESTAMP', 1184: 'TIMESTAMPTZ', 1083: 'TIME', 1266: 'TIME', 1186: 'INTERVAL', 17: 'BLOB',
};

/**
 * How values arrive: big integers and decimals as numbers when exact (text
 * otherwise), dates and times as they are written (never moved to another
 * time zone), JSON as its text.
 */
const asText = (v: string) => v;
const parsers: Record<number, (v: string) => unknown> = {
  20: exactInteger,
  1700: exactDecimal,
  1082: asText,
  1114: asText,
  1184: asText,
  1083: asText,
  1266: asText,
  1186: asText,
  114: asText,
  3802: asText,
};
const types = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    const own = parsers[oid];
    return own ?? (pg.types.getTypeParser as (oid: number, format?: 'text' | 'binary') => (v: string) => unknown)(oid, format);
  },
};

/** The parts of a postgres:// address, so the user and the password never come from it. */
export function postgresTarget(url: string): { host: string; port: number; database: string; ssl: pg.ClientConfig['ssl'] } {
  const u = new URL(url);
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  // require: encrypted, any certificate; verify-ca / verify-full: the certificate must be trusted (and name the host).
  const mode = tlsMode(u.searchParams.get('sslmode'), 'PostgreSQL');
  const ssl = mode === 'encrypt' ? { rejectUnauthorized: false } : mode === 'verify' ? { rejectUnauthorized: true } : undefined;
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || 5432, database: database || 'postgres', ssl };
}

export function createPostgresConnector(settings: ConnectionSettings, password: string, context: ConnectorContext = {}): Connector {
  return guarded(postgresDriver(settings, password), settings, context);
}

/**
 * The driver: one statement in a read-only transaction, with the search path on the team's schemas, the server's
 * own time limit, the plan checked when a person wrote the query, and its rows read through a cursor. The rest
 * (turns, the time limit from here, rows and bytes kept) is the kernel's.
 */
export function postgresDriver(settings: ConnectionSettings, password: string): Driver<{ text: string; values: unknown[] }> {
  const where = postgresTarget(settings.url);
  const config: pg.PoolConfig = {
    host: where.host,
    port: where.port,
    database: where.database,
    user: settings.username,
    password,
    ...(where.ssl ? { ssl: where.ssl } : {}),
    max: Math.max(1, settings.maxConcurrent),
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    application_name: 'statzy',
    types,
  };
  const pool = new pg.Pool(config);
  // A connection dropped while idle must not take the server down.
  pool.on('error', (err) => log.warn('postgres', 'An idle connection to a team database was lost', { error: err.message }));
  const schemas = settings.databases ?? [];
  /** Type names looked up once, for types outside TYPE_NAMES (citext, geometry, domains…). */
  const looked = new Map<number, string>();

  /** Asks the server to stop one statement, from a connection of its own. */
  const cancel = async (pid: number | undefined) => {
    if (!pid) return;
    const killer = new pg.Client({ ...config, types: undefined });
    try {
      await killer.connect();
      await killer.query('SELECT pg_cancel_backend($1)', [pid]);
    } catch {
      // The statement's own time limit stops it anyway.
    } finally {
      await killer.end().catch(() => undefined);
    }
  };

  async function typeNames(client: pg.PoolClient, fields: { dataTypeID: number }[]): Promise<string[]> {
    const unknown = [...new Set(fields.map((f) => f.dataTypeID).filter((id) => !TYPE_NAMES[id] && !looked.has(id)))];
    if (unknown.length) {
      const r = await client.query<{ oid: number; name: string }>('SELECT oid::int AS oid, format_type(oid, NULL) AS name FROM pg_type WHERE oid = ANY($1::oid[])', [unknown]);
      for (const row of r.rows) looked.set(row.oid, row.name);
    }
    return fields.map((f) => TYPE_NAMES[f.dataTypeID] ?? looked.get(f.dataTypeID) ?? 'VARCHAR');
  }

  return {
    dialect: 'postgres',
    bind: bindPostgres,
    async run({ text, values }, control, sink) {
      const client = await pool.connect();
      control.heard();
      const pid = (client as unknown as { processID?: number }).processID;
      let broken = false;
      const stop = () => {
        broken = true;
        void cancel(pid);
      };
      if (control.signal.aborted) stop();
      else control.signal.addEventListener('abort', stop, { once: true });
      try {
        // In one round trip (statements without values go as one simple query): the read-only transaction, the
        // server's own time limit, '…' read without backslash escapes (as the checks read it) and the team's schemas.
        await client.query(
          [
            'BEGIN READ ONLY',
            `SET LOCAL statement_timeout = ${Math.max(1, Math.ceil(control.timeoutMs))}`,
            'SET LOCAL standard_conforming_strings = on',
            ...(schemas.length ? [`SET LOCAL search_path = ${schemas.map((s) => quoteName(s, 'postgres')).join(', ')}`] : []),
          ].join('; '),
        );
        if (control.checked && schemas.length) {
          const plan = await client.query({ text: `EXPLAIN (VERBOSE, FORMAT JSON) ${text}`, values });
          // JSON comes as its text (see parsers): the plan is read as the structure it describes.
          const raw: unknown = plan.rows[0]?.['QUERY PLAN'];
          checkPostgresPlan(typeof raw === 'string' ? JSON.parse(raw) : raw, schemas);
        }
        await client.query({ text: `DECLARE pt_rows NO SCROLL CURSOR FOR ${text}`, values });
        // One more row than is kept tells that the answer was cut. Read in growing batches: a wide answer stops at the
        // kernel's byte budget instead of being held whole first, and a long one takes few round trips.
        let left = control.maxRows + 1;
        let batch = FIRST_BATCH;
        let described = false;
        while (left > 0) {
          const fetched = await client.query({ text: `FETCH FORWARD ${Math.min(batch, left)} FROM pt_rows`, rowMode: 'array' });
          if (!described) {
            const names = await typeNames(client, fetched.fields);
            sink.columns(fetched.fields.map((f, i): ColumnInfo => ({ name: f.name, type: names[i]! })));
            described = true;
          }
          let kept = true;
          for (const row of fetched.rows as unknown[][]) {
            kept = sink.row(row.map((v) => (Buffer.isBuffer(v) ? hexOf(v) : v)));
            if (!kept) break;
          }
          if (!kept || fetched.rows.length < Math.min(batch, left)) break;
          left -= fetched.rows.length;
          batch = Math.min(batch * 2, LAST_BATCH);
        }
        await client.query('ROLLBACK');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {
          broken = true;
        });
        throw err;
      } finally {
        control.signal.removeEventListener('abort', stop);
        client.release(broken);
      }
    },
    catalog: {
      sql: {
        databases: `SELECT nspname FROM pg_catalog.pg_namespace
          WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' AND has_schema_privilege(nspname, 'USAGE')
          ORDER BY 1`,
        tables: `SELECT n.nspname, c.relname,
                CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' ELSE 'foreign table' END,
                CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint END,
                coalesce(obj_description(c.oid, 'pg_class'), '')
           FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = ANY({databases:Array(String)}) AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND has_table_privilege(c.oid, 'SELECT')
          ORDER BY 1, 2`,
        columns: `SELECT a.attname, format_type(a.atttypid, a.atttypmod), coalesce(col_description(a.attrelid, a.attnum), '')
           FROM pg_catalog.pg_attribute a
           JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = {database:String} AND c.relname = {table:String} AND a.attnum > 0 AND NOT a.attisdropped
          ORDER BY a.attnum`,
      },
    },
    sampleQuery: (database, table, rows) => ({ sql: `SELECT * FROM ${quoteName(database, 'postgres')}.${quoteName(table, 'postgres')} LIMIT ${Math.max(0, Math.floor(rows))}` }),
    // A view runs with its owner's rights: its first rows are checked like a query, or a view could show another schema's.
    checkSamples: true,
    explain: postgresError,
    async close() {
      await pool.end();
    },
  };
}
