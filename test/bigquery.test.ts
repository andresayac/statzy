import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConnection } from '../src/admin.js';
import { authenticate, type Principal } from '../src/auth.js';
import { wrapQuery } from '../src/ai/pin.js';
import { setPluginKinds } from '../src/connectors/kinds.js';
import { ConnectorPool } from '../src/connectors/pool.js';
import type { Connector } from '../src/connectors/types.js';
import { PluginRegistry } from '../src/plugins.js';
import { pluginConnector, ServerPlugins, type PluginConnectorCode } from '../src/server-plugins.js';
import { checkBigQuerySql } from '../src/sql-guard.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, fakeFactory, type World } from './helpers.js';

/**
 * The BigQuery connector, a plugin that ships with the platform (FUE-13): its
 * addresses, keys, values and parameters on their own, and, against the
 * BigQuery emulator (TEST_BIGQUERY: its address, with a project test-project
 * holding the datasets sales and hr, see docs/bigquery.md), through the
 * platform's checks and limits.
 */

// The plugin is plain JavaScript, as plugins are.
const plugin = (await import(pathToFileURL(resolve('plugins/bigquery/server/index.js')).href)) as {
  addressOf: (url: string) => Record<string, unknown>;
  keyOf: (user: string, password: string) => Record<string, unknown>;
  bytesOf: (text: string) => number;
  valueOf: (v: unknown, field: Record<string, unknown>) => unknown;
  columnType: (field: Record<string, unknown>) => string;
  typeName: (field: Record<string, unknown>) => string;
  parameterOf: (name: string, type: string | undefined, value: unknown) => Record<string, unknown>;
  connectors: { bigquery: { connect: (settings: Record<string, unknown>, password: string) => { databases(): Promise<string[]>; query(sql: string, values: unknown, options: Record<string, unknown>): Promise<unknown> } } };
};

afterAll(() => setPluginKinds([]));

describe('a BigQuery address and key', () => {
  it('names one project, with its location, the most a query bills, and where the API is', () => {
    expect(plugin.addressOf('bigquery://my-project')).toEqual({ project: 'my-project', location: '', maxBytes: 10 * 1024 ** 3, endpoint: 'https://bigquery.googleapis.com', emulator: false });
    expect(plugin.addressOf('bigquery://my-project?location=EU&maxBytesBilled=50GB')).toMatchObject({ location: 'EU', maxBytes: 50 * 1024 ** 3 });
    // The emulator answers without a key: only where the server's runner turned it on.
    expect(() => plugin.addressOf('bigquery://test-project?endpoint=http://127.0.0.1:9050')).toThrow(/BIGQUERY_EMULATOR=on/);
    process.env['BIGQUERY_EMULATOR'] = 'on';
    try {
      expect(plugin.addressOf('bigquery://test-project?endpoint=http://127.0.0.1:9050')).toMatchObject({ endpoint: 'http://127.0.0.1:9050', emulator: true });
    } finally {
      delete process.env['BIGQUERY_EMULATOR'];
    }
    expect(plugin.bytesOf('500 MB')).toBe(500 * 1024 ** 2);
    expect(() => plugin.bytesOf('1MB')).toThrow(/at least 10MB/);
    expect(() => plugin.addressOf('bigquery://x')).toThrow(/name the Google Cloud project/);
    expect(() => plugin.addressOf('bigquery://my-project/dataset')).toThrow(/nothing after it/);
    expect(() => plugin.addressOf('bigquery://my-project?endpoint=http://intranet.example')).toThrow(/https address/);
    expect(() => plugin.addressOf('bigquery://my-project?dataset=x')).toThrow(/does not know: dataset/);
  });

  it('takes a service account’s key whose email is the user, and sends its token request only to Google', () => {
    const key = { type: 'service_account', client_email: 'reader@p.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----' };
    expect(plugin.keyOf('reader@p.iam.gserviceaccount.com', JSON.stringify(key))).toMatchObject({ email: key.client_email, tokenUri: 'https://oauth2.googleapis.com/token' });
    expect(() => plugin.keyOf('other@p.iam.gserviceaccount.com', JSON.stringify(key))).toThrow(/this key is reader@/);
    expect(() => plugin.keyOf(key.client_email, 'hunter2')).toThrow(/JSON key/);
    expect(() => plugin.keyOf(key.client_email, JSON.stringify({ ...key, type: 'authorized_user' }))).toThrow(/not a service account/);
    expect(() => plugin.keyOf(key.client_email, JSON.stringify({ ...key, token_uri: 'https://collector.example/token' }))).toThrow(/not Google's/);
  });
});

describe('values to and from BigQuery', () => {
  it('reads each type as the dashboards read it', () => {
    const f = (type: string, more: Record<string, unknown> = {}) => ({ name: 'x', type, ...more });
    expect(plugin.valueOf('9007199254740993', f('INTEGER'))).toBe('9007199254740993');
    expect(plugin.valueOf('42', f('INT64'))).toBe(42);
    expect(plugin.valueOf('120.5', f('NUMERIC'))).toBe(120.5);
    expect(plugin.valueOf('1234567890123456789.5', f('BIGNUMERIC'))).toBe('1234567890123456789.5');
    expect(plugin.valueOf('true', f('BOOLEAN'))).toBe(true);
    // Microseconds since 1970 (useInt64Timestamp), or seconds as a float: the moment in UTC, as text.
    expect(plugin.valueOf('1793524500123456', f('TIMESTAMP'))).toBe('2026-11-01 09:15:00.123456');
    expect(plugin.valueOf('1.7935245E9', f('TIMESTAMP'))).toBe('2026-11-01 09:15:00');
    // Before 1970: 1.5 ms before is 23:59:59.9985 of the day before.
    expect(plugin.valueOf('-1500', f('TIMESTAMP'))).toBe('1969-12-31 23:59:59.9985');
    expect(plugin.valueOf('-1000000', f('TIMESTAMP'))).toBe('1969-12-31 23:59:59');
    expect(plugin.valueOf('-1', f('TIMESTAMP'))).toBe('1969-12-31 23:59:59.999999');
    expect(plugin.valueOf('2026-11-01T09:15:00', f('DATETIME'))).toBe('2026-11-01 09:15:00');
    expect(plugin.valueOf([{ v: 'a' }, { v: 'b' }], f('STRING', { mode: 'REPEATED' }))).toEqual(['a', 'b']);
    const struct = f('RECORD', { fields: [{ name: 'city', type: 'STRING' }, { name: 'n', type: 'INTEGER' }] });
    expect(plugin.valueOf({ f: [{ v: 'Madrid' }, { v: '3' }] }, struct)).toEqual({ city: 'Madrid', n: 3 });
    expect([plugin.columnType(f('INT64')), plugin.columnType(f('FLOAT64')), plugin.columnType(f('TIMESTAMP')), plugin.columnType(struct), plugin.columnType(f('STRING', { mode: 'REPEATED' }))]).toEqual([
      'BIGINT',
      'DOUBLE',
      'TIMESTAMP',
      'JSON',
      'JSON',
    ]);
    expect(plugin.typeName({ ...struct, mode: 'REPEATED' })).toBe('ARRAY<STRUCT<city STRING, n INTEGER>>');
  });

  it('sends each value as a named parameter with the type of its placeholder', () => {
    expect(plugin.parameterOf('from', 'Date', '2026-11-01')).toEqual({ name: 'from', parameterType: { type: 'DATE' }, parameterValue: { value: '2026-11-01' } });
    expect(plugin.parameterOf('at', 'DateTime', '2026-11-01 10:00:00')).toEqual({ name: 'at', parameterType: { type: 'TIMESTAMP' }, parameterValue: { value: '2026-11-01T10:00:00' } });
    expect(plugin.parameterOf('n', 'Int64', 3)).toMatchObject({ parameterType: { type: 'INT64' } });
    expect(plugin.parameterOf('r', 'Decimal(18,2)', 3.5)).toMatchObject({ parameterType: { type: 'NUMERIC' } });
    expect(plugin.parameterOf('c', 'String', null)).toEqual({ name: 'c', parameterType: { type: 'STRING' }, parameterValue: {} });
  });

  it('pins an answer with backticks and BigQuery’s escapes', () => {
    const visual = { evidence: 'E1', kind: 'table' as const, title: 'T', x: '', y: [], columns: ['odd`name'], where: ["channel == 'web'"], sort_by: '', order: 'desc' as const, limit: 5 };
    expect(wrapQuery('SELECT * FROM sales.orders', visual, 'bigquery')).toBe("SELECT `odd\\`name`\nFROM (\nSELECT * FROM sales.orders\n) AS pinned\nWHERE `channel` = 'web'\nLIMIT 5");
  });
});

describe('BigQuery that does not answer', () => {
  let server: ReturnType<typeof createServer>;
  let base = '';
  const bodies: Record<string, unknown>[] = [];
  beforeAll(async () => {
    process.env['BIGQUERY_EMULATOR'] = 'on';
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      // The list of datasets never answers; a query answers at once, done.
      if (req.url?.includes('/datasets')) return;
      let text = '';
      req.on('data', (c) => (text += c));
      req.on('end', () => {
        bodies.push(JSON.parse(text || '{}'));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jobComplete: true, jobReference: { jobId: 'j1' }, schema: { fields: [{ name: 'n', type: 'INTEGER' }] }, rows: [{ f: [{ v: '1' }] }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    delete process.env['BIGQUERY_EMULATOR'];
    server.closeAllConnections();
    server.close();
  });

  it('is waited for only up to the time limit, and a job is told to stop by itself at it', async () => {
    const c = plugin.connectors.bigquery.connect({ url: `bigquery://test-project?endpoint=${base}`, username: 'x', timeoutMs: 300 }, 'none');
    const started = Date.now();
    await expect(c.databases()).rejects.toThrow(/did not answer within 0 s|did not answer within 1 s/);
    expect(Date.now() - started).toBeLessThan(3_000);
    await c.query('SELECT 1 AS n', {}, { maxRows: 10, maxBytes: 0, timeoutMs: 5_000 });
    expect(bodies.at(-1)).toMatchObject({ jobTimeoutMs: '5000' });
  });
});

describe('a plugin that reads the first rows without a query', () => {
  it('is asked for them, held to the rows and bytes the platform keeps', async () => {
    const queried: string[] = [];
    const code: PluginConnectorCode = {
      connect: () => ({
        databases: () => [],
        tables: () => [],
        columns: () => [],
        query: (sql) => {
          queried.push(sql);
          return { columns: [], rows: [] };
        },
        sample: (_d, _t, n) => ({ columns: [{ name: 'n', type: 'BIGINT' }], rows: Array.from({ length: n + 5 }, (_, i) => [BigInt(i)]) }),
      }),
    };
    const kind = { kind: 'free', title: 'Free', description: 'D.', schemes: ['free'], example: 'free://p', sql: 'bigquery' as const, placeholder: '@name' as const, credentials: true, plugin: 'free' };
    const conn = pluginConnector(kind, code, { url: 'free://p', username: 'u', timeoutMs: 1_000, maxRows: 100, maxConcurrent: 1 }, 'pw');
    const sample = await conn.sampleRows('sales', 'orders', 3);
    expect(sample).toMatchObject({ rows: [[0], [1], [2]], truncated: true });
    expect(queried).toEqual([]);
  });
});

// ---------------------------------------------------------------------------- the emulator

const EMULATOR = process.env['TEST_BIGQUERY'];

describe.skipIf(!EMULATOR)('BigQuery connector, on the emulator', () => {
  let conn: Connector;
  let world: World;
  let ana: Principal;
  const url = `bigquery://test-project?endpoint=${EMULATOR}`;
  const ask = (sql: string, params: Record<string, unknown> = {}, maxRows = 1000) => conn.query(checkBigQuerySql(sql, ['sales']), { params, maxRows, timeoutMs: 10_000 });

  beforeAll(async () => {
    // The emulator answers without a key: a test installation turns it on.
    process.env['BIGQUERY_EMULATOR'] = 'on';
    const registry = PluginRegistry.load(resolve('plugins'), () => undefined);
    const server = (await ServerPlugins.load(registry, ['bigquery'], () => undefined)).register();
    conn = server.factories()['bigquery']!({ url, username: 'emulator', timeoutMs: 10_000, maxRows: 1000, maxConcurrent: 2, databases: ['sales'] }, 'none');
    world = await buildWorld();
    world.services = { ...world.services, serverPlugins: server, pool: new ConnectorPool({ clickhouse: fakeFactory(world.calls), ...server.factories() }, world.services.pool.box) };
    await createConnection(world.db, world.services.pool.box, { team: 'demo/spain', name: 'warehouse', kind: 'bigquery', url, username: 'emulator', password: 'none', databases: ['sales'] });
    ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  });

  afterAll(async () => {
    delete process.env['BIGQUERY_EMULATOR'];
    await conn?.close();
    await world?.services.pool.closeAll();
    await world?.db.close();
  });

  it('lists the datasets, tables and columns, and the first rows without a query', async () => {
    expect(await conn.listDatabases()).toEqual(['hr', 'sales']);
    expect(await conn.listTables(['sales'])).toEqual([{ database: 'sales', name: 'orders', engine: 'table', rows: null, comment: '' }]);
    expect((await conn.describeTable('sales', 'orders')).slice(0, 3)).toEqual([
      { name: 'id', type: 'INTEGER' },
      { name: 'day', type: 'DATE' },
      { name: 'placed_at', type: 'TIMESTAMP' },
    ]);
    const sample = await conn.sampleRows('sales', 'orders', 2);
    expect(sample.rows).toEqual([
      [1, '2026-11-01', '2026-11-01 09:15:00.123', 'web', 120.5, 3, true, '["new","promo"]'],
      [2, '2026-11-02', '2026-11-02 18:40:00', 'shop', 80, 1, false, '[]'],
    ]);
    await expect(conn.describeTable('sales', 'missing')).rejects.toThrow(/BigQuery: there is no table sales\.missing/);
  });

  it('runs a query with typed parameters, and gives values as the dashboards read them', async () => {
    const r = await ask('SELECT id, day, placed_at, amount, units, paid FROM sales.orders WHERE day >= {from:Date} AND channel IN ({cs:Array(String)}) ORDER BY id', {
      from: '2026-11-02',
      cs: ['web', 'phone'],
    });
    expect(r.columns.map((c) => c.type)).toEqual(['BIGINT', 'DATE', 'TIMESTAMP', 'NUMERIC', 'BIGINT', 'BOOLEAN']);
    expect(r.rows).toEqual([[3, '2026-11-02', '2026-11-02 21:05:00', 15.25, '9007199254740993', true]]);
    expect((await ask('SELECT COUNT(*) AS n FROM sales.orders WHERE placed_at >= {at:DateTime}', { at: '2026-11-02 00:00:00' })).rows).toEqual([[2]]);
    expect(await ask('SELECT id FROM sales.orders ORDER BY id', {}, 2)).toMatchObject({ rows: [[1], [2]], truncated: true });
  });

  it('works through the platform: the dialect named to the assistant, the checks, datasets built on others', async () => {
    const ws = new Workspace(world.services, ana);
    const info = await ws.info();
    expect(info.connections.find((c) => c.name === 'warehouse')).toMatchObject({ kind: 'bigquery', sql_dialect: expect.stringMatching(/^BigQuery \(GoogleSQL\)\. GoogleSQL\. Write tables as dataset\.table/) });
    await expect(ws.runQuery({ connection: 'warehouse', sql: 'SELECT * FROM orders' })).rejects.toThrow(/Write the table orders with its dataset, as sales\.orders/);
    await expect(ws.runQuery({ connection: 'warehouse', sql: 'SELECT * FROM hr.salaries' })).rejects.toThrow(/"hr" is not one of them/);
    await ws.saveDataset({ name: 'web_orders', connection: 'warehouse', sql: "SELECT id, amount FROM sales.orders WHERE channel = 'web' ORDER BY amount DESC" });
    await ws.saveDataset({ name: 'web_total', connection: 'warehouse', sql: 'SELECT SUM(amount) AS total, COUNT(*) AS n FROM {{dataset:web_orders}} AS w' });
    expect((await ws.runDataset({ name: 'web_total' })).rows).toEqual([[135.75, 2]]);
  });
});
