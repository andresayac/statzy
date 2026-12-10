import { pluginKind } from '../connectors/kinds.js';
import { Gate } from '../connectors/pool.js';
import type { ConnectionSettings, Connector, QueryResult, SqlDialect, TableInfo, ColumnInfo, Lane } from '../connectors/types.js';
import type { AgentOp } from './protocol.js';
import { agentOffline, isOnline, type AgentRelay } from './relay.js';

const DIALECTS: Record<string, SqlDialect> = { clickhouse: 'clickhouse', postgres: 'postgres', mysql: 'mysql' };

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
    listDatabases: async () => (await call('listDatabases', [])) as string[],
    listTables: async (databases) => (await call('listTables', [databases])) as TableInfo[],
    describeTable: async (database, table) => (await call('describeTable', [database, table])) as ColumnInfo[],
    sampleRows: async (database, table, rows, options) =>
      (await call('sampleRows', [database, table, rows, options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}], { signal: options?.signal })) as QueryResult,
    query: async (sql, options) => {
      // Tables of other connections are for the connection of imported files only, never one an agent reaches.
      const { signal, tables: _tables, lane, ...rest } = options;
      return (await call('query', [sql, rest], { signal, timeoutMs: options.timeoutMs, lane })) as QueryResult;
    },
    // The agent keeps its own connectors, and closes those it no longer uses.
    close: async () => undefined,
  };
}
