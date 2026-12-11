import { createHash } from 'node:crypto';
import { ClickHouseError, ClickHouseLogLevel, createClient, type ClickHouseSettings, type ResultSet, type Row } from '@clickhouse/client';
import { UserError } from '../errors.js';
import { log } from '../log.js';
import { checkParsedQuery } from '../sql-guard.js';
import { nameParameters, plainValue } from './clickhouse-params.js';
import { cannotReach, guarded, isUnreachable, type Driver, type RowSink, type RunControl } from './kernel.js';
import { cancelled } from './pool.js';
import { databaseError, exactDecimal, exactInteger, HINTS as ADVICE, type Hint } from './sql-values.js';
import { RESULT_BYTES, type ColumnInfo, type ConnectionSettings, type Connector, type ConnectorContext } from './types.js';

/** What to do about ClickHouse's commonest errors, by error code. */
const HINTS: Record<string, Hint> = {
  '47': ADVICE.columns,
  '60': ADVICE.tables,
  '62': ADVICE.syntax,
  '81': ADVICE.databases,
  '159': ADVICE.tooLong,
  '164': ADVICE.readOnly,
  '181': ADVICE.final,
  '184': ADVICE.nestedAggregate,
  '215': ADVICE.groupBy,
  '241': ADVICE.memory,
  '456': ADVICE.params,
  '457': ADVICE.paramType,
  '497': ADVICE.noAccess,
};

/** Lines of EXPLAIN AST read at most: a query whose tree is longer is not run. */
const MAX_AST_LINES = 20_000;
/** How long a query the parsed check let through is not asked about again, and how many of them are kept. */
const PASSED_FOR_MS = 24 * 60 * 60 * 1000;
const PASSED_KEPT = 2_000;

function cleanServerText(text: string): string {
  return (text.split('\n')[0] ?? '')
    .replace(/\s*\(version [^)]*\)\.?\s*$/, '')
    .replace(/^Code: \d+\.\s*/, '')
    .replace(/^DB::Exception:\s*/, '')
    .slice(0, 600);
}

function translate(err: unknown): Error {
  if (err instanceof UserError) return err;
  if (err instanceof ClickHouseError) return databaseError('ClickHouse', `${err.code}${err.type ? ` (${err.type})` : ''}`, cleanServerText(err.message), HINTS[err.code]);
  if (isUnreachable(err)) return cannotReach(err);
  return err instanceof Error ? err : new Error(String(err));
}

/** An error the server wrote into the body after the result had started, instead of a row. */
function brokenResult(text: string): UserError {
  const shown = cleanServerText(text) || text.slice(0, 600);
  return new UserError(`ClickHouse stopped while sending the result: ${shown}`, 'invalid', 'query.broken_result', { p1: shown });
}

const SERVER_ERROR = /^Code: \d+\. DB::Exception: /;

type Convert = (value: unknown) => unknown;

type Reviver = (this: unknown, key: string, value: unknown, context?: { source?: string }) => unknown;
/**
 * A row as JSON, each number whose text a JavaScript number does not write
 * back the same kept as that text (a long decimal, an integer past 2^53):
 * without the settings that quote them, the server writes them bare. The
 * converters below then make numbers of the exact ones.
 */
export const parseKeepingDigits = (text: string): unknown =>
  (JSON.parse as (text: string, reviver: Reviver) => unknown)(text, (_key, value, context) =>
    typeof value === 'number' && context?.source !== undefined && String(value) !== context.source ? context.source : value,
  );

/** A decimal, quoted by the server, becomes a number when the number reads back as the same text. */
const decimal: Convert = exactDecimal;
/** A 64-bit or larger integer, quoted by the server, becomes a number when it is exact. */
const bigInteger: Convert = exactInteger;
const float: Convert = (v) => (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : v);

/** How to turn a column's values into numbers, by its ClickHouse type; undefined when they stay as they come. */
function converter(type: string): Convert | undefined {
  const t = type.trim();
  const wrapped = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(t);
  if (wrapped) return converter(wrapped[1]!);
  const array = /^Array\((.*)\)$/.exec(t);
  if (array) {
    const inner = converter(array[1]!);
    return inner ? (v) => (Array.isArray(v) ? v.map(inner) : v) : undefined;
  }
  if (/^U?Int(64|128|256)$/.test(t)) return bigInteger;
  if (/^Decimal/.test(t)) return decimal;
  if (/^(Float(32|64)|U?Int(8|16|32))$/.test(t)) return float;
  return undefined;
}

/**
 * Which settings the credential's profile lets queries send: all of them; the
 * read-only guard, the server's time limit and exact numbers (base); the
 * read-only guard and exact numbers alone, when a constraint of the profile
 * refuses the time limit (guard); or none (a readonly = 1 profile).
 */
type SettingsMode = 'all' | 'base' | 'guard' | 'none';

export function createClickHouseConnector(settings: ConnectionSettings, password: string, context: ConnectorContext = {}): Connector {
  return guarded(clickHouseDriver(settings, password), settings, context);
}

/** A ClickHouse statement: its text and the values of its {name:Type} placeholders, which the server binds itself. */
interface Statement {
  sql: string;
  params: Record<string, unknown>;
}

/**
 * The driver: settings decided once for the credential's profile (the server's own limits when it takes them), a
 * query a person wrote checked against how the server parsed it (EXPLAIN AST, remembered for a day once it
 * passed), and the answer streamed, with an error the server writes after the result started told as such. The
 * rest (turns, the time limit from here, a server not answering, rows and bytes kept) is the kernel's.
 */
export function clickHouseDriver(settings: ConnectionSettings, password: string): Driver<Statement> {
  const clientOptions = {
    url: settings.url,
    username: settings.username,
    password,
    ...(settings.defaultDatabase ? { database: settings.defaultDatabase } : {}),
    application: 'statzy',
    request_timeout: settings.timeoutMs + 15_000,
    max_open_connections: Math.max(1, settings.maxConcurrent),
    // Errors are translated and stored in query_log; the client's own log
    // would print every failed query, with its settings, to the console.
    log: { level: ClickHouseLogLevel.OFF },
  };
  const client = createClient(clientOptions);
  // The same, asking the server to compress what it answers: a long result, or the parsed tree of a long
  // query, crosses a slow link in a fraction of the time. The server takes that as one more setting, so
  // this one is used only once the probe below has seen the credential's profile accept it.
  const packed = createClient({ ...clientOptions, compression: { response: true, request: false } });
  /** The client queries go through: the compressed one when the profile takes it. */
  let reader = client;

  const settingsFor = (mode: SettingsMode, timeoutMs: number, maxRows: number, maxBytes: number): ClickHouseSettings | undefined => {
    if (mode === 'none') return undefined;
    const guard: ClickHouseSettings = {
      readonly: '2',
      cancel_http_readonly_queries_on_client_close: 1,
      // 64-bit integers and decimals come quoted, so no digit is lost: they become numbers below when exact.
      output_format_json_quote_64bit_integers: 1,
      output_format_json_quote_decimals: 1,
    };
    if (mode === 'guard') return guard;
    const base: ClickHouseSettings = { ...guard, max_execution_time: Math.ceil(timeoutMs / 1000) };
    if (mode === 'base') return base;
    // The server stops building the result past the limits; the rows read here are counted again by the kernel.
    // Its bytes are counted in memory, which can be several times the text: the text budget stops first.
    return { ...base, max_result_rows: String(maxRows + 1), max_result_bytes: String(maxBytes * 10), result_overflow_mode: 'break' };
  };

  // Decided once, with a query the platform writes, before the first query of a person:
  // a credential whose profile is readonly=1 rejects any setting; one with constraints may
  // reject the result limits. Afterwards an error 164 from a query is an ordinary error.
  let mode: Promise<SettingsMode> | undefined;
  const settingsMode = (): Promise<SettingsMode> => {
    if (!mode) {
      const decided = (async (): Promise<SettingsMode> => {
        // With compressed answers first: the usual credential takes everything at the first try.
        const candidates = [
          ['all', packed],
          ['all', client],
          ['base', client],
          // A profile whose constraints refuse the time limit still keeps queries read-only on the server.
          ['guard', client],
        ] as const;
        for (const [candidate, through] of candidates) {
          try {
            const rs = await through.query({
              query: 'SELECT 1',
              format: 'JSONCompactEachRow',
              clickhouse_settings: settingsFor(candidate, settings.timeoutMs, 1, RESULT_BYTES.tool)!,
            });
            await rs.json();
            reader = through;
            if (candidate === 'guard') {
              log.warn('clickhouse', "The credential's profile refuses the platform's time limit (max_execution_time): the server stops no query at it, the platform stops it from here. Loosen the constraint in its profile.", { host: new URL(settings.url).host, user: settings.username });
            }
            return candidate;
          } catch (err) {
            // 164: settings cannot change in readonly mode; 452: a constraint of the profile.
            if (err instanceof ClickHouseError && (err.code === '164' || err.code === '452')) continue;
            throw err;
          }
        }
        reader = client;
        // Said once per connection: without settings, a query the platform gives up on keeps running on the server.
        log.warn('clickhouse', 'The credential accepts no settings (readonly = 1): the server applies no time or result limit of the platform, and does not stop a query the platform gives up on. Give the user readonly = 2, or set max_execution_time and cancel_http_readonly_queries_on_client_close = 1 in its profile.', { host: new URL(settings.url).host, user: settings.username });
        return 'none';
      })();
      // A server that cannot be reached decides nothing: the next query asks again.
      decided.catch(() => {
        if (mode === decided) mode = undefined;
      });
      mode = decided;
    }
    return mode;
  };

  /** The decided settings, or the caller's patience: the probe is one for every query and cannot be stopped for one. */
  const probed = (signal: AbortSignal): Promise<SettingsMode> =>
    new Promise<SettingsMode>((resolve, reject) => {
      const leave = () => reject(cancelled());
      if (signal.aborted) return leave();
      signal.addEventListener('abort', leave, { once: true });
      settingsMode().then(
        (decided) => {
          signal.removeEventListener('abort', leave);
          resolve(decided);
        },
        (err: unknown) => {
          signal.removeEventListener('abort', leave);
          reject(err);
        },
      );
    });

  /**
   * One statement, its rows to the sink as they come. The server's own time limit stops it (and says so); the
   * kernel's signal stops it from here.
   */
  async function stream(sql: string, params: Record<string, unknown>, control: RunControl, sink: RowSink, current: SettingsMode): Promise<void> {
    const ctrl = new AbortController();
    let resultSet: ResultSet<'JSONCompactEachRowWithNamesAndTypes'> | undefined;
    // Before the answer starts, aborting the request stops it; once rows are streaming the
    // client no longer listens to that signal, and closing the result set stops the reading.
    const stop = () => {
      ctrl.abort();
      resultSet?.close();
    };
    if (control.signal.aborted) stop();
    else control.signal.addEventListener('abort', stop, { once: true });
    try {
      const clickhouseSettings = settingsFor(current, control.timeoutMs, control.maxRows, control.maxBytes);
      let rs: ResultSet<'JSONCompactEachRowWithNamesAndTypes'>;
      try {
        rs = await reader.query({
          query: sql,
          format: 'JSONCompactEachRowWithNamesAndTypes',
          abort_signal: ctrl.signal,
          ...(Object.keys(params).length ? { query_params: params } : {}),
          ...(clickhouseSettings ? { clickhouse_settings: clickhouseSettings } : {}),
        });
      } catch (err) {
        // An error of the server's own: it is there.
        if (err instanceof ClickHouseError) control.heard();
        throw err;
      }
      resultSet = rs;
      control.heard();
      if (control.signal.aborted) rs.close();
      let names: string[] | undefined;
      let types: string[] | undefined;
      let convert: (Convert | undefined)[] = [];
      // With one column, the last row is held back: a server that writes errors in the output format ends the body
      // with ["Code: …"], which reads like a row.
      let held: { values: unknown[]; weight: number } | null = null;
      let open = true;
      // Numbers come quoted with the settings; without them, their digits are read from the text.
      const parse = current === 'none' ? parseKeepingDigits : (text: string): unknown => JSON.parse(text);
      const give = (values: unknown[], weight: number): boolean => {
        for (let i = 0; i < values.length; i++) {
          const f = convert[i];
          if (f && values[i] !== null) values[i] = f(values[i]);
        }
        return sink.row(values, weight);
      };
      read: for await (const batch of rs.stream()) {
        for (const row of batch as Row[]) {
          // Before 25.x, a query WITH TOTALS (or with extremes) adds a blank line and then
          // the totals row. Later versions leave them out of this format: stopping at the
          // blank line gives the same rows on every version.
          if (names && types && row.text.trim() === '') break read;
          let values: unknown;
          try {
            values = parse(row.text);
          } catch {
            throw brokenResult(row.text);
          }
          if (!Array.isArray(values) || (names && values.length !== names.length)) throw brokenResult(row.text);
          if (!names || !types) {
            if (!values.every((v) => typeof v === 'string')) throw brokenResult(row.text);
            if (!names) names = values as string[];
            else {
              types = values as string[];
              const columns: ColumnInfo[] = names.map((name, i) => ({ name, type: types![i] ?? '' }));
              convert = columns.map((c) => converter(c.type));
              sink.columns(columns);
            }
            continue;
          }
          const weight = row.text.length + 1;
          if (names.length !== 1) {
            if (!give(values, weight)) {
              open = false;
              break read;
            }
            continue;
          }
          if (held && !give(held.values, held.weight)) {
            open = false;
            held = null;
            break read;
          }
          held = { values, weight };
        }
      }
      if (held) {
        const last = held.values[0];
        if (open && typeof last === 'string' && SERVER_ERROR.test(last)) throw brokenResult(last);
        give(held.values, held.weight);
      }
      // No rows at all still has its columns.
      if (names && !types) sink.columns(names.map((name) => ({ name, type: '' })));
    } finally {
      control.signal.removeEventListener('abort', stop);
      resultSet?.close();
    }
  }

  // A query the parsed check let through is not asked about again for a day: its text, the databases it may
  // read and the values of the parameters that could name something (nameParameters) are all the check reads.
  // A query it refused is checked every time.
  const passed = new Map<string, number>();
  const passKey = (sql: string, databases: readonly string[], params: Record<string, unknown> | undefined): string | undefined => {
    const naming = nameParameters(sql, Object.keys(params ?? {})).sort();
    // A value that could be written to the server in more than one way is asked about every time.
    if (!naming.every((name) => plainValue(params![name]))) return undefined;
    return createHash('sha256')
      .update(JSON.stringify([sql, databases, naming.map((name) => [name, params![name]])]))
      .digest('base64');
  };
  const hasPassed = (key: string | undefined): boolean => {
    const until = key === undefined ? undefined : passed.get(key);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    passed.delete(key!);
    return false;
  };
  const remember = (key: string | undefined) => {
    if (key === undefined) return;
    passed.delete(key);
    passed.set(key, Date.now() + PASSED_FOR_MS);
    if (passed.size > PASSED_KEPT) passed.delete(passed.keys().next().value!);
  };

  /** How the server parsed a query, line by line; a tree too long to read is refused. */
  async function parsedTree(statement: Statement, control: RunControl, current: SettingsMode): Promise<string[]> {
    const lines: string[] = [];
    let cut = false;
    const sink: RowSink = {
      columns: () => undefined,
      row: (values) => {
        if (lines.length >= MAX_AST_LINES) {
          cut = true;
          return false;
        }
        lines.push(String(values[0]));
        return true;
      },
    };
    await stream(`EXPLAIN AST ${statement.sql}`, statement.params, { ...control, maxRows: MAX_AST_LINES, maxBytes: 4 * 1024 * 1024 }, sink, current);
    if (cut) throw new UserError('The query is too long to check. Split it into smaller queries.', 'invalid', 'query.too_long_to_check');
    return lines;
  }

  return {
    dialect: 'clickhouse',
    // The server binds the values itself (query_params).
    bind: (sql, params) => ({ sql, params }),
    async run(statement, control, sink) {
      const current = await probed(control.signal);
      // Without the time limit, the server sets none of its own: a silence would not mean it is down.
      if (current === 'none' || current === 'guard') control.heard();
      const databases = control.checked ? settings.databases : undefined;
      if (databases) {
        const key = passKey(statement.sql, databases, statement.params);
        if (!hasPassed(key)) {
          checkParsedQuery(await parsedTree(statement, control, current), databases);
          remember(key);
          control.next();
        }
      }
      await stream(statement.sql, statement.params, control, sink, current);
    },
    // A query a person wrote may first be checked: two statements.
    statements: (checked) => (checked && settings.databases ? 2 : 1),
    catalog: {
      sql: {
        databases: "SELECT name FROM system.databases WHERE name NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema') ORDER BY name",
        tables: `SELECT database, name, engine, total_rows, comment
         FROM system.tables
         WHERE database IN {databases:Array(String)} AND NOT is_temporary
         ORDER BY database, name`,
        columns: `SELECT name, type, comment FROM system.columns
         WHERE database = {database:String} AND table = {table:String}
         ORDER BY position`,
      },
    },
    sampleQuery: (database, table, rows) => ({ sql: 'SELECT * FROM {db:Identifier}.{t:Identifier} LIMIT {n:UInt32}', params: { db: database, t: table, n: rows } }),
    explain: translate,
    async close() {
      await Promise.all([client.close(), packed.close()]);
    },
  };
}
