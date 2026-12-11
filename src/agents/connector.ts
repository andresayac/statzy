import { UserError } from '../errors.js';
import { pluginKind } from '../connectors/kinds.js';
import { Gate } from '../connectors/pool.js';
import type { ConnectionSettings, Connector, QueryResult, SqlDialect, TableInfo, ColumnInfo, Lane } from '../connectors/types.js';
import type { AgentOp } from './protocol.js';
import { agentOffline, isOnline, type AgentRelay } from './relay.js';

const DIALECTS: Record<string, SqlDialect> = { clickhouse: 'clickhouse', postgres: 'postgres', mysql: 'mysql' };

/**
 * An answer whose shape is not the operation's: an agent of another version,
 * or a plugin on its machine that answers otherwise. Said as such, rather
 * than failing later where the rows are read.
 */
const unreadable = () =>
  new UserError("The agent sent an answer the platform does not read: run the agent of this platform's version.", 'invalid', 'connection.agent_answer');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function namesOf(v: unknown): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw unreadable();
  return v;
}

function tablesOf(v: unknown): TableInfo[] {
  if (!Array.isArray(v)) throw unreadable();
  return v.map((t) => {
    if (!isRecord(t) || typeof t['database'] !== 'string' || typeof t['name'] !== 'string') throw unreadable();
    return {
      database: t['database'],
      name: t['name'],
      engine: typeof t['engine'] === 'string' ? t['engine'] : '',
      rows: typeof t['rows'] === 'number' ? t['rows'] : null,
      comment: typeof t['comment'] === 'string' ? t['comment'] : '',
    };
  });
}

function columnsOf(v: unknown): ColumnInfo[] {
  if (!Array.isArray(v)) throw unreadable();
  return v.map((c) => {
    if (!isRecord(c) || typeof c['name'] !== 'string' || typeof c['type'] !== 'string') throw unreadable();
    return { name: c['name'], type: c['type'], ...(typeof c['comment'] === 'string' && c['comment'] ? { comment: c['comment'] } : {}) };
  });
}

function resultOf(v: unknown): QueryResult {
  if (!isRecord(v) || !Array.isArray(v['rows']) || !v['rows'].every(Array.isArray)) throw unreadable();
  return {
    columns: columnsOf(v['columns']),
    rows: v['rows'] as unknown[][],
    truncated: v['truncated'] === true,
    elapsedMs: typeof v['elapsedMs'] === 'number' ? v['elapsedMs'] : 0,
  };
}

/**
 * A connection's connector when an agent reaches its database: each
 * operation goes to the agent as a job, which runs it with the platform's
 * own connector for that kind of database (or the plugin's that adds it), in
 * the database's network. The
 * connection's limit of queries at once holds here, so they wait on the
 * platform rather than pile up at the agent. gate: the connection's turns,
 * which the pool shares between its credentials (the team's and areas' own).
 */
export function agentConnector(relay: AgentRelay, agentId: string, kind: string, settings: ConnectionSettings, password: string, gate = new Gate(settings.maxConcurrent)): Connector {
  const call = async (op: AgentOp, args: unknown[], options: { signal?: AbortSignal | undefined; timeoutMs?: number; lane?: Lane | undefined } = {}): Promise<unknown> => {
    // Told at once, rather than after waiting for an agent that is not there.
    if (!(await isOnline(relay, agentId))) throw agentOffline();
    const timeoutMs = options.timeoutMs ?? settings.timeoutMs;
    return gate.run(() => relay.run(agentId, { op, kind, settings, password, args }, { timeoutMs, signal: options.signal }), options.signal, timeoutMs, options.lane);
  };
  const dialect = DIALECTS[kind] ?? pluginKind(kind)?.sql;
  return {
    ...(dialect ? { dialect } : {}),
    listDatabases: async () => namesOf(await call('listDatabases', [])),
    listTables: async (databases) => tablesOf(await call('listTables', [databases])),
    describeTable: async (database, table) => columnsOf(await call('describeTable', [database, table])),
    sampleRows: async (database, table, rows, options) =>
      resultOf(await call('sampleRows', [database, table, rows, options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}], { signal: options?.signal })),
    query: async (sql, options) => {
      // Tables of other connections are for the connection of imported files only, never one an agent reaches.
      const { signal, tables: _tables, lane, ...rest } = options;
      return resultOf(await call('query', [sql, rest], { signal, timeoutMs: options.timeoutMs, lane }));
    },
    // The agent keeps its own connectors, and closes those it no longer uses.
    close: async () => undefined,
  };
}
