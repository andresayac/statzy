import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { UserError } from './errors.js';
import { guarded, type Driver, type RowSink } from './connectors/kernel.js';
import { cancelled } from './connectors/pool.js';
import { setPluginKinds, type PluginConnectorKind } from './connectors/kinds.js';
import type { ColumnInfo, ConnectionSettings, Connector, ConnectorContext, ConnectorFactory, SqlDialect, TableInfo } from './connectors/types.js';
import { replacePlaceholders } from './sql-guard.js';
import { partTexts, type ConnectorSpec, type FormatSpec, type PluginRegistry, type Translation } from './plugins.js';

/**
 * The code plugins run in the server: connectors to kinds of database the
 * platform does not have, and formats to download data in. A plugin names it
 * in its manifest ("server": an ES module) and exports what it declares:
 *
 *   export const connectors = { sqlite: { connect(settings, password) { … } } };
 *   export const formats = { xlsx: { write({ title, columns, rows, locale }) { … } } };
 *
 * It runs with the server's own rights, so only the plugins whoever runs the
 * server allows are loaded (SERVER_PLUGINS). The platform keeps everything
 * else: a connector's SQL has passed the read-only checks of the dialect it
 * follows, its values are bound by the platform, and its answers are held to
 * the connection's limits (time, rows, bytes, queries at once) here.
 */

/** What a plugin's connector is given: the connection's settings. */
export interface PluginConnectionSettings {
  url: string;
  username: string;
  databases: readonly string[];
  defaultDatabase?: string | undefined;
  timeoutMs: number;
  maxRows: number;
}

/** What a plugin's connector does, for one connection. */
export interface PluginConnection {
  /** Databases (or schemas) the credential can read. */
  databases(): Promise<string[]> | string[];
  tables(databases: readonly string[]): Promise<PluginTable[]> | PluginTable[];
  columns(database: string, table: string): Promise<ColumnInfo[]> | ColumnInfo[];
  /**
   * Runs read-only SQL with the values in its placeholders. At most maxRows
   * rows are kept. `types` says each value's type as its {name:Type} did
   * (String, Int64, Float64, Decimal(18,2), Date, DateTime, Bool, UUID),
   * without Nullable or Array, in the shape of `values`. maxBytes is about
   * what the platform keeps of the answer (its rows as JSON): a connector that
   * reads rows as they come can stop once it has read that much, instead of
   * holding every row first. One that does not is still held to it.
   */
  query(
    sql: string,
    values: unknown[] | Record<string, unknown>,
    options: { maxRows: number; maxBytes: number; timeoutMs: number; signal: AbortSignal; types: string[] | Record<string, string> },
  ): Promise<{ columns: ColumnInfo[]; rows: unknown[][] }> | { columns: ColumnInfo[]; rows: unknown[][] };
  /**
   * The first rows of a table, when the database gives them without a query
   * (BigQuery reads them free, where a query would bill the whole table).
   * Without it, the platform asks for them with a query.
   */
  sample?(
    database: string,
    table: string,
    rows: number,
    options: { timeoutMs: number; signal: AbortSignal },
  ): Promise<{ columns: ColumnInfo[]; rows: unknown[][] }> | { columns: ColumnInfo[]; rows: unknown[][] };
  close?(): Promise<void> | void;
}

export interface PluginTable {
  database: string;
  name: string;
  rows?: number | null;
  comment?: string;
  engine?: string;
}

export interface PluginConnectorCode {
  connect(settings: PluginConnectionSettings, password: string): PluginConnection | Promise<PluginConnection>;
}

/** Data to write as a file: a data source's columns and rows, in the page's language. */
export interface FormatInput {
  title: string;
  columns: { name: string; type?: string }[];
  rows: unknown[][];
  locale: string;
}

export interface PluginFormatCode {
  write(input: FormatInput): Uint8Array | string | Promise<Uint8Array | string>;
}

/** A format to download data in, as people choose it. */
export interface DataFormat {
  id: string;
  title: string;
  extension: string;
  contentType: string;
  plugin: string;
  /** Its title in other languages, by language code. */
  texts?: Record<string, { title?: string }>;
}

/** Longest a format may take to write one file. */
const WRITE_LIMIT_MS = 30_000;

/** A placeholder's type without Nullable, LowCardinality or Array around it: the type of each value. */
export function valueTypeOf(type: string): string {
  let t = type.trim();
  for (let m = /^(Nullable|LowCardinality|Array)\s*\((.*)\)$/i.exec(t); m; m = /^(Nullable|LowCardinality|Array)\s*\((.*)\)$/i.exec(t)) t = m[2]!.trim();
  return t;
}

/** The SQL with its placeholders written as the driver takes them, the values, and their types. A list goes in as one value per item. */
export function bindValues(
  sql: string,
  dialect: SqlDialect,
  style: PluginConnectorKind['placeholder'],
  params: Record<string, unknown> = {},
): { text: string; values: unknown[] | Record<string, unknown>; types: string[] | Record<string, string> } {
  const list: unknown[] = [];
  const listTypes: string[] = [];
  const named: Record<string, unknown> = {};
  const namedTypes: Record<string, string> = {};
  const byName = style === ':name' || style === '@name';
  const text = replacePlaceholders(sql, dialect, (name, type) => {
    const value = Object.hasOwn(params, name) ? params[name] : null;
    const itemType = valueTypeOf(type);
    // IN ({ids:Array(String)}): one placeholder per item; none is NULL, which matches nothing.
    const items = /^\s*(Nullable\s*\(\s*)?Array\s*\(/i.test(type) ? (Array.isArray(value) && value.length ? value : [null]) : [value];
    return items
      .map((item, i) => {
        if (byName) {
          const key = items.length > 1 || Array.isArray(value) ? `${name}_${i}` : name;
          named[key] = item;
          namedTypes[key] = itemType;
          return `${style[0]}${key}`;
        }
        list.push(item);
        listTypes.push(itemType);
        return style === '?' ? '?' : `$${list.length}`;
      })
      .join(', ');
  });
  return byName ? { text, values: named, types: namedTypes } : { text, values: list, types: listTypes };
}

/** A value as the rest of the platform keeps it: JSON-safe, binary as hex. */
function cleanValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (v instanceof Uint8Array) return `0x${Buffer.from(v.subarray(0, 64)).toString('hex')}${v.length > 64 ? '…' : ''}`;
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  return v;
}

function quote(name: string, dialect: SqlDialect): string {
  if (dialect === 'tsql') return `[${name.replace(/]/g, ']]')}]`;
  // BigQuery escapes with a backslash, and reads a dot inside backticks as a path.
  if (dialect === 'bigquery') return `\`${name.replace(/[\\`]/g, '\\$&')}\``;
  return dialect === 'mysql' || dialect === 'clickhouse' ? `\`${name.replace(/`/g, '``')}\`` : `"${name.replace(/"/g, '""')}"`;
}

/** The first rows of a table, in the dialect's words (SQL Server has TOP, not LIMIT). */
export function sampleSql(database: string, table: string, rows: number, dialect: SqlDialect): string {
  const n = Math.max(0, Math.floor(rows));
  const from = `${quote(database, dialect)}.${quote(table, dialect)}`;
  return dialect === 'tsql' ? `SELECT TOP (${n}) * FROM ${from}` : `SELECT * FROM ${from} LIMIT ${n}`;
}

/** A plugin's error in words the person and the assistant can act on, never a stack. */
function pluginError(title: string, err: unknown): UserError {
  if (err instanceof UserError) return err;
  const message = (err instanceof Error ? err.message : String(err)).split('\n')[0]!.slice(0, 500);
  return new UserError(`${title}: ${message}`);
}

/** Waits for a plugin's answer within a time limit; past it, the query is cancelled and refused. */
async function within<T>(work: (signal: AbortSignal) => Promise<T> | T, limitMs: number, outer: AbortSignal | undefined, late: () => UserError): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let cancel: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(late());
    }, limitMs);
    cancel = () => {
      controller.abort();
      reject(cancelled());
    };
    if (outer?.aborted) cancel();
    else outer?.addEventListener('abort', cancel, { once: true });
  });
  const running = Promise.resolve().then(() => work(controller.signal));
  // A plugin that answers after it was given up on is not heard.
  running.catch(() => undefined);
  try {
    return await Promise.race([running, stopped]);
  } finally {
    clearTimeout(timer);
    if (cancel) outer?.removeEventListener('abort', cancel);
  }
}

/**
 * A plugin's connection as a connector of the platform: the same limits as the platform's own (the kernel's),
 * the queries a connection runs at once counted across every server process as the built-ins' are.
 */
export function pluginConnector(kind: PluginConnectorKind, code: PluginConnectorCode, settings: ConnectionSettings, password: string, context: ConnectorContext = {}): Connector {
  return guarded(pluginDriver(kind, code, settings, password), settings, context);
}

/** A plugin's connector as a driver of the kernel: its calls, its answers held to what the platform keeps. */
function pluginDriver(kind: PluginConnectorKind, code: PluginConnectorCode, settings: ConnectionSettings, password: string): Driver<ReturnType<typeof bindValues>> {
  const given: PluginConnectionSettings = {
    url: settings.url,
    username: settings.username,
    databases: settings.databases ?? [],
    defaultDatabase: settings.defaultDatabase,
    timeoutMs: settings.timeoutMs,
    maxRows: settings.maxRows,
  };
  let opened: Promise<PluginConnection> | null = null;
  const connection = () => {
    opened ??= Promise.resolve()
      .then(() => code.connect(given, password))
      .catch((err: unknown) => {
        opened = null;
        throw pluginError(kind.title, err);
      });
    return opened;
  };

  /** A plugin's answer to the sink, with values the platform can keep. */
  function give(answer: { columns: ColumnInfo[]; rows: unknown[][] } | null | undefined, sink: RowSink): void {
    if (!answer || !Array.isArray(answer.columns) || !Array.isArray(answer.rows)) throw new UserError(`${kind.title}: the connector answered without columns and rows.`);
    const columns = answer.columns.map((col) => ({ name: String(col.name), type: String(col.type ?? 'String') }));
    sink.columns(columns);
    for (const row of answer.rows) {
      if (!sink.row((Array.isArray(row) ? row : []).slice(0, columns.length).map(cleanValue))) break;
    }
  }

  return {
    dialect: kind.sql,
    bind: (sql, params) => bindValues(sql, kind.sql, kind.placeholder, params),
    async run({ text, values, types }, control, sink) {
      // The platform cannot tell what a plugin's database limits itself: past the time limit, it took too long.
      control.heard();
      const c = await connection();
      const timeoutMs = Math.min(control.timeoutMs, settings.timeoutMs);
      // One row past what is kept tells that the answer was cut.
      const limit = Math.min(control.maxRows, settings.maxRows);
      give(await c.query(text, values, { maxRows: limit + 1, maxBytes: control.maxBytes, timeoutMs, signal: control.signal, types }), sink);
    },
    catalog: {
      calls: {
        databases: async () => (await (await connection()).databases()).map(String),
        tables: async (dbs) => {
          const c = await connection();
          return (await c.tables(dbs)).map((t): TableInfo => ({ database: String(t.database), name: String(t.name), engine: t.engine ?? '', rows: typeof t.rows === 'number' ? t.rows : null, comment: t.comment ?? '' }));
        },
        columns: async (database, table) => (await (await connection()).columns(database, table)).map((col) => ({ name: String(col.name), type: String(col.type ?? 'String'), ...(col.comment ? { comment: String(col.comment) } : {}) })),
      },
    },
    sampleQuery: (database, table, rows) => ({ sql: sampleSql(database, table, rows, kind.sql) }),
    // Read without a query when the database can (BigQuery bills a query of the whole table).
    async sample(database, table, rows, control, sink) {
      control.heard();
      const c = await connection();
      if (!c.sample) return false;
      give(await c.sample(database, table, rows, { timeoutMs: settings.timeoutMs, signal: control.signal }), sink);
      return true;
    },
    explain: (err) => pluginError(kind.title, err),
    // A plugin that does not stop when told is not waited for.
    settleMs: 0,
    async close() {
      const c = opened;
      opened = null;
      if (c) await (await c.catch(() => null))?.close?.();
    },
  };
}

/** The server code of the plugins whoever runs the server allowed: its connectors and formats. */
export class ServerPlugins {
  readonly kinds: PluginConnectorKind[];
  readonly formats: DataFormat[];
  readonly #connectors = new Map<string, PluginConnectorCode>();
  readonly #writers = new Map<string, PluginFormatCode>();

  constructor(
    loaded: { plugin: string; connectors: [ConnectorSpec, PluginConnectorCode][]; formats: [FormatSpec, PluginFormatCode][]; translations?: Record<string, Translation> | undefined }[] = [],
  ) {
    this.kinds = [];
    this.formats = [];
    for (const p of loaded) {
      for (const [spec, code] of p.connectors) {
        this.kinds.push({ ...spec, credentials: spec.credentials ?? true, plugin: p.plugin, texts: partTexts(p, 'connectors', spec.kind) });
        this.#connectors.set(spec.kind, code);
      }
      for (const [spec, code] of p.formats) {
        this.formats.push({ ...spec, plugin: p.plugin, texts: partTexts(p, 'formats', spec.id) });
        this.#writers.set(spec.id, code);
      }
    }
  }

  /**
   * Loads the server modules of the allowed plugins. A plugin whose module
   * does not load, or lacks what its manifest declares, keeps its components
   * and themes; its connectors and formats are left out, and the log says why.
   */
  static async load(registry: PluginRegistry, allowed: readonly string[], log: (message: string) => void = console.warn): Promise<ServerPlugins> {
    const loaded: ConstructorParameters<typeof ServerPlugins>[0] = [];
    // A name that loads nothing (a typo, a plugin that was skipped or has no server code) is said, not ignored.
    for (const name of allowed) {
      const p = registry.get(name);
      if (!p) log(`SERVER_PLUGINS names "${name}", which is not a loaded plugin: check the name, and the log above for a plugin that was skipped.`);
      else if (!p.server) log(`SERVER_PLUGINS names "${name}", which has no server code: it changes nothing.`);
    }
    for (const p of registry.list()) {
      if (!p.server) continue;
      if (!allowed.includes(p.name)) {
        log(`Plugin "${p.name}": its server code is not loaded (not in SERVER_PLUGINS), so its connectors and formats are off.`);
        continue;
      }
      try {
        const mod = (await import(pathToFileURL(resolve(p.dir, p.server)).href)) as {
          connectors?: Record<string, Partial<PluginConnectorCode>>;
          formats?: Record<string, Partial<PluginFormatCode>>;
        };
        const missing = [
          ...p.connectors.filter((c) => typeof mod.connectors?.[c.kind]?.connect !== 'function').map((c) => `connectors.${c.kind}.connect`),
          ...p.formats.filter((f) => typeof mod.formats?.[f.id]?.write !== 'function').map((f) => `formats.${f.id}.write`),
        ];
        if (missing.length) {
          log(`Plugin "${p.name}": its server module ${p.server} does not export ${missing.join(', ')}; its connectors and formats are off.`);
          continue;
        }
        loaded.push({
          plugin: p.name,
          translations: p.translations,
          connectors: p.connectors.map((c) => [c, mod.connectors![c.kind] as PluginConnectorCode]),
          formats: p.formats.map((f) => [f, mod.formats![f.id] as PluginFormatCode]),
        });
      } catch (err) {
        log(`Plugin "${p.name}": its server module ${p.server} did not load (${err instanceof Error ? err.message.split('\n')[0] : err}); its connectors and formats are off.`);
      }
    }
    const plugins = new ServerPlugins(loaded);
    return plugins;
  }

  /** Makes its kinds of connection known to the rest of the server (addresses, SQL checks, the assistant). */
  register(): this {
    setPluginKinds(this.kinds, [...this.kinds.map((k) => k.plugin), ...this.formats.map((f) => f.plugin)]);
    return this;
  }

  /** Connector factories by kind, for the connector pool. */
  factories(): Record<string, ConnectorFactory> {
    return Object.fromEntries(
      this.kinds.map((k) => [
        k.kind,
        ((settings: ConnectionSettings, password: string, context?: ConnectorContext) => pluginConnector(k, this.#connectors.get(k.kind)!, settings, password, context)) satisfies ConnectorFactory,
      ]),
    );
  }

  format(id: string): DataFormat | undefined {
    return this.formats.find((f) => f.id === id);
  }

  /** Writes data as a file in a plugin's format. */
  async write(id: string, input: FormatInput): Promise<Uint8Array> {
    const format = this.format(id);
    const code = this.#writers.get(id);
    if (!format || !code) throw new UserError(`There is no format "${id}".`, 'invalid', 'format.unknown', { p1: id });
    const out = await within(() => code.write(input), WRITE_LIMIT_MS, undefined, () => new UserError(`${format.title}: writing the file took too long.`)).catch((err: unknown) => {
      throw pluginError(format.title, err);
    });
    if (typeof out === 'string') return new TextEncoder().encode(out);
    if (out instanceof Uint8Array) return out;
    throw new UserError(`${format.title}: the format wrote no file.`);
  }
}
