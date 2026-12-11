import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import tedious from 'tedious';
import { createConnection } from '../src/admin.js';
import { authenticate, type Principal } from '../src/auth.js';
import { wrapQuery } from '../src/ai/pin.js';
import { setPluginKinds, type PluginConnectorKind } from '../src/connectors/kinds.js';
import { ConnectorPool } from '../src/connectors/pool.js';
import type { Connector } from '../src/connectors/types.js';
import { PluginRegistry } from '../src/plugins.js';
import { pluginConnector, ServerPlugins, type PluginConnectorCode } from '../src/server-plugins.js';
import { checkTsqlSql } from '../src/sql-guard.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, fakeFactory, type World } from './helpers.js';

/**
 * The SQL Server connector, a plugin that ships with the platform (FUE-13):
 * its addresses, values and types on their own, and, against a test SQL
 * Server (TEST_SQLSERVER, never production: it creates and drops pt_shop and
 * the login pt_reader), through the platform's checks and limits.
 */

// The plugin is plain JavaScript, as plugins are.
const plugin: unknown = await import(pathToFileURL(resolve('plugins/sqlserver/server/index.js')).href);
const { addressOf, cellValue, columnType, paramOf, typeName } = plugin as {
  addressOf: (url: string) => Record<string, unknown>;
  cellValue: (value: unknown, type: string) => unknown;
  columnType: (meta: { type: { name: string }; dataLength?: number }) => string;
  paramOf: (type: string | undefined, value: unknown) => { type: { name: string }; value: unknown; options?: unknown };
  typeName: (type: string, length: number, precision: number, scale: number) => string;
};

afterAll(() => setPluginKinds([]));

describe('a SQL Server address', () => {
  it('names the server and one database, with the options it knows', () => {
    expect(addressOf('sqlserver://db.example.com/sales')).toEqual({ host: 'db.example.com', port: 1433, database: 'sales', encrypt: true, trustServerCertificate: false, readOnlyIntent: false });
    expect(addressOf('mssql://10.0.0.5:14330/Sales%20DB?encrypt=false&TrustServerCertificate=true&applicationIntent=ReadOnly')).toEqual({
      host: '10.0.0.5',
      port: 14330,
      database: 'Sales DB',
      encrypt: false,
      trustServerCertificate: true,
      readOnlyIntent: true,
    });
    expect(addressOf('sqlserver://[fd00::5]/sales?encrypt=strict')).toMatchObject({ host: 'fd00::5', encrypt: 'strict' });
  });

  it('says what is wrong with one it cannot use', () => {
    expect(() => addressOf('sqlserver://db.example.com')).toThrow(/name one database after the server/);
    expect(() => addressOf('sqlserver://db.example.com/a/b')).toThrow(/name one database/);
    expect(() => addressOf('sqlserver://sa:pw@db.example.com/sales')).toThrow(/in their own fields/);
    expect(() => addressOf('sqlserver://db.example.com/sales?instance=SQLEXPRESS')).toThrow(/does not know: instance.*reached by its port/);
    expect(() => addressOf('sqlserver://db.example.com/sales?encrypt=maybe')).toThrow(/true, false or strict/);
    expect(() => addressOf('db.example.com')).toThrow(/is not an address/);
  });
});

describe('values to and from SQL Server', () => {
  it('sends each value with the type of its parameter', () => {
    const { TYPES } = tedious;
    expect(paramOf('Int64', 5)).toMatchObject({ type: TYPES.BigInt, value: 5 });
    // Past what a number holds exactly, the text as written: SQL Server reads it as the column's type.
    expect(paramOf('UInt64', '18446744073709551615')).toEqual({ type: TYPES.VarChar, value: '18446744073709551615' });
    expect(paramOf('Int64', '9007199254740993')).toEqual({ type: TYPES.VarChar, value: '9007199254740993' });
    expect(paramOf('Decimal(38,2)', '12345678901234567.89')).toEqual({ type: TYPES.VarChar, value: '12345678901234567.89' });
    expect(paramOf('Decimal(18,2)', '12.5')).toMatchObject({ type: TYPES.Float, value: 12.5 });
    expect(paramOf('Float64', '2.5')).toMatchObject({ type: TYPES.Float, value: 2.5 });
    expect(paramOf('Decimal(18,2)', 3)).toMatchObject({ type: TYPES.Float, value: 3 });
    expect(paramOf('Bool', 1)).toMatchObject({ type: TYPES.Bit, value: true });
    expect(paramOf('Bool', 'false')).toMatchObject({ type: TYPES.Bit, value: false });
    expect(paramOf('Bool', '0')).toMatchObject({ type: TYPES.Bit, value: false });
    expect(paramOf('Bool', 'TRUE')).toMatchObject({ type: TYPES.Bit, value: true });
    expect(paramOf('Bool', 'maybe')).toMatchObject({ type: TYPES.VarChar, value: 'maybe' });
    expect(paramOf('UUID', 'a0b1')).toMatchObject({ type: TYPES.UniqueIdentifier });
    // Texts in ASCII as VARCHAR, so an index on a VARCHAR column is used; others as NVARCHAR.
    expect(paramOf('String', 'web')).toMatchObject({ type: TYPES.VarChar, value: 'web' });
    expect(paramOf('String', 'José')).toMatchObject({ type: TYPES.NVarChar, value: 'José' });
    // Dates as the day written, whatever the server's language (2026-02-03 is never 2 March).
    const day = paramOf('Date', '2026-02-03');
    expect(day.type).toBe(TYPES.Date);
    expect((day.value as Date).toISOString()).toBe('2026-02-03T00:00:00.000Z');
    expect((paramOf('DateTime', '2026-02-03 08:15:30.25').value as Date).toISOString()).toBe('2026-02-03T08:15:30.250Z');
    expect((paramOf('DateTime64(3)', '2026-02-03T08:15:30+02:00').value as Date).toISOString()).toBe('2026-02-03T06:15:30.000Z');
    expect(paramOf('Date', '2026-02-30')).toMatchObject({ type: TYPES.VarChar, value: '2026-02-30' });
    expect(paramOf('Date', null)).toMatchObject({ type: TYPES.Date, value: null });
    // Without a type, the value says it.
    expect(paramOf(undefined, 7)).toMatchObject({ type: TYPES.BigInt });
    expect(paramOf(undefined, 0.5)).toMatchObject({ type: TYPES.Float });
    expect(paramOf(undefined, false)).toMatchObject({ type: TYPES.Bit });
  });

  it('reads columns in the words the dashboards read, and values as the platform keeps them', () => {
    const col = (name: string, dataLength?: number) => columnType({ type: { name }, ...(dataLength ? { dataLength } : {}) });
    expect([col('Int'), col('IntN', 8), col('IntN', 4), col('BigInt'), col('FloatN', 4), col('FloatN', 8), col('DecimalN'), col('MoneyN')]).toEqual([
      'INTEGER',
      'BIGINT',
      'INTEGER',
      'BIGINT',
      'REAL',
      'DOUBLE',
      'NUMERIC',
      'NUMERIC',
    ]);
    expect([col('BitN'), col('Date'), col('DateTime2'), col('DateTimeN'), col('DateTimeOffset'), col('Time'), col('UniqueIdentifier'), col('VarBinary'), col('NVarChar')]).toEqual([
      'BOOLEAN',
      'DATE',
      'TIMESTAMP',
      'TIMESTAMP',
      'TIMESTAMPTZ',
      'TIME',
      'UUID',
      'BLOB',
      'VARCHAR',
    ]);
    const at = new Date(Date.UTC(2026, 10, 2, 21, 5, 0, 120));
    expect(cellValue(at, 'DATE')).toBe('2026-11-02');
    expect(cellValue(at, 'TIMESTAMP')).toBe('2026-11-02 21:05:00.120');
    expect(cellValue(new Date(Date.UTC(2026, 10, 2, 21, 5)), 'TIMESTAMP')).toBe('2026-11-02 21:05:00');
    expect(cellValue(at, 'TIMESTAMPTZ')).toBe('2026-11-02T21:05:00.120Z');
    // datetime2 and time keep seven digits of a second: the driver gives those past the millisecond apart.
    const fine = Object.defineProperty(new Date(Date.UTC(2026, 10, 2, 21, 5, 0, 120)), 'nanosecondsDelta', { value: 0.0004567 });
    expect(cellValue(fine, 'TIMESTAMP')).toBe('2026-11-02 21:05:00.1204567');
    expect(cellValue(fine, 'TIMESTAMPTZ')).toBe('2026-11-02T21:05:00.1204567Z');
    expect(cellValue(Object.defineProperty(new Date(Date.UTC(1970, 0, 1, 8, 30)), 'nanosecondsDelta', { value: 0.00005 }), 'TIME')).toBe('08:30:00.00005');
    expect(cellValue(new Date(Date.UTC(1970, 0, 1, 8, 30)), 'TIME')).toBe('08:30:00');
    expect(cellValue('9007199254740993', 'BIGINT')).toBe('9007199254740993');
    expect(cellValue('42', 'BIGINT')).toBe(42);
    expect(cellValue(null, 'DATE')).toBeNull();
    expect([typeName('nvarchar', 200, 0, 0), typeName('varchar', -1, 0, 0), typeName('decimal', 9, 12, 2), typeName('datetime2', 8, 27, 3), typeName('int', 4, 10, 0)]).toEqual([
      'NVARCHAR(100)',
      'VARCHAR(MAX)',
      'DECIMAL(12,2)',
      'DATETIME2(3)',
      'INT',
    ]);
  });

  it('pins an answer as T-SQL: TOP, [names], N\'texts\' and an ordered query read from inside', () => {
    const visual = { evidence: 'E1', kind: 'table' as const, title: 'T', x: '', y: [], columns: ['channel', 'odd]name'], where: ["channel == 'web'"], sort_by: 'channel', order: 'asc' as const, limit: 5 };
    expect(wrapQuery('SELECT channel, n AS [odd]]name] FROM sales.orders ORDER BY n', visual, 'tsql')).toBe(
      "SELECT TOP (5) [channel], [odd]]name]\nFROM (\nSELECT channel, n AS [odd]]name] FROM sales.orders ORDER BY n\nOFFSET 0 ROWS\n) AS pinned\nWHERE [channel] = N'web'\nORDER BY [channel] ASC",
    );
  });
});

// ---------------------------------------------------------------------------- a test SQL Server

const ADMIN = process.env['TEST_SQLSERVER'];

/** Runs batches as the test server's admin (tedious directly: the connector only reads, and rolls back). */
async function asAdmin(batches: string[]): Promise<void> {
  const u = new URL(ADMIN!);
  const conn = new tedious.Connection({
    server: u.hostname,
    authentication: { type: 'default', options: { userName: decodeURIComponent(u.username), password: decodeURIComponent(u.password) } },
    options: { port: Number(u.port) || 1433, database: 'master', trustServerCertificate: true, encrypt: true },
  });
  await new Promise<void>((done, fail) => conn.connect((err) => (err ? fail(err) : done())));
  try {
    for (const sql of batches) {
      await new Promise<void>((done, fail) => conn.execSqlBatch(new tedious.Request(sql, (err) => (err ? fail(err) : done()))));
    }
  } finally {
    conn.close();
  }
}

describe.skipIf(!ADMIN)('SQL Server connector, on a test server', () => {
  let kind: PluginConnectorKind;
  let conn: Connector;
  let url: string;
  let world: World;
  let ana: Principal;
  const ask = (sql: string, params: Record<string, unknown> = {}, more: { maxRows?: number; timeoutMs?: number } = {}) =>
    conn.query(checkTsqlSql(sql, ['sales', 'dbo']), { params, maxRows: more.maxRows ?? 1000, timeoutMs: more.timeoutMs ?? 10_000 });

  beforeAll(async () => {
    await asAdmin([
      "IF DB_ID('pt_shop') IS NOT NULL BEGIN ALTER DATABASE pt_shop SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE pt_shop; END",
      "IF SUSER_ID('pt_reader') IS NOT NULL DROP LOGIN pt_reader",
      'CREATE DATABASE pt_shop',
      "CREATE LOGIN pt_reader WITH PASSWORD = 'Reader_pass_2026!', CHECK_POLICY = OFF",
      `USE pt_shop;
       EXEC('CREATE SCHEMA sales'); EXEC('CREATE SCHEMA hr');
       CREATE TABLE sales.orders (id int PRIMARY KEY, day date NOT NULL, placed_at datetime2(3) NOT NULL, channel varchar(20) NOT NULL, customer nvarchar(100) NULL, amount decimal(12,2) NOT NULL, units bigint NOT NULL, paid bit NOT NULL);
       EXEC sp_addextendedproperty 'MS_Description', N'One row per order', 'SCHEMA', 'sales', 'TABLE', 'orders';
       INSERT INTO sales.orders VALUES
         (1, '2026-11-01', '2026-11-01 09:15:00.123', 'web', N'Ana Ruiz', 120.50, 3, 1),
         (2, '2026-11-02', '2026-11-02 18:40:00', 'shop', N'Luis Gil', 80.00, 1, 0),
         (3, '2026-11-02', '2026-11-02 21:05:00', 'web', N'José Núñez', 15.25, 9007199254740993, 1),
         (4, '2026-11-03', '2026-11-03 10:00:00', 'phone', NULL, 0, 2, 1);
       EXEC('CREATE VIEW sales.daily AS SELECT day, COUNT(*) AS orders, SUM(amount) AS revenue FROM sales.orders GROUP BY day');
       CREATE TABLE hr.salaries (person nvarchar(100), salary money);
       INSERT INTO hr.salaries VALUES (N'Ana Ruiz', 5000);
       CREATE TABLE dbo.channels (code varchar(20) PRIMARY KEY, name nvarchar(50));
       INSERT INTO dbo.channels VALUES ('web', N'Web'), ('shop', N'Tienda'), ('phone', N'Teléfono');
       CREATE USER pt_reader FOR LOGIN pt_reader;
       GRANT SELECT ON SCHEMA::sales TO pt_reader;
       GRANT SELECT ON SCHEMA::dbo TO pt_reader;`,
    ]);
    const u = new URL(ADMIN!);
    url = `sqlserver://${u.host}/pt_shop?trustServerCertificate=true`;
    const registry = PluginRegistry.load(resolve('plugins'), () => undefined);
    const server = (await ServerPlugins.load(registry, ['sqlserver'], () => undefined)).register();
    kind = server.kinds.find((k) => k.kind === 'sqlserver')!;
    const factory = server.factories()['sqlserver']!;
    conn = factory({ url, username: 'pt_reader', timeoutMs: 10_000, maxRows: 1000, maxConcurrent: 2, databases: ['sales', 'dbo'] }, 'Reader_pass_2026!');

    world = await buildWorld();
    world.services = { ...world.services, serverPlugins: server, pool: new ConnectorPool({ clickhouse: fakeFactory(world.calls), ...server.factories() }, world.services.pool.box) };
    await createConnection(world.db, world.services.pool.box, { team: 'demo/spain', name: 'erp', kind: 'sqlserver', url, username: 'pt_reader', password: 'Reader_pass_2026!', databases: ['sales', 'dbo'] });
    ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  }, 60_000);

  afterAll(async () => {
    await conn?.close();
    await world?.services.pool.closeAll();
    await world?.db.close();
    await asAdmin([
      "IF DB_ID('pt_shop') IS NOT NULL BEGIN ALTER DATABASE pt_shop SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE pt_shop; END",
      "IF SUSER_ID('pt_reader') IS NOT NULL DROP LOGIN pt_reader",
    ]).catch(() => undefined);
  }, 60_000);

  it('lists the schemas, tables and columns the login can see', async () => {
    expect(kind).toMatchObject({ sql: 'tsql', placeholder: '@name', port: 1433 });
    expect(await conn.listDatabases()).toEqual(['dbo', 'sales']);
    expect(await conn.listTables(['sales', 'dbo', 'hr'])).toEqual([
      { database: 'dbo', name: 'channels', engine: 'table', rows: 3, comment: '' },
      { database: 'sales', name: 'daily', engine: 'view', rows: null, comment: '' },
      { database: 'sales', name: 'orders', engine: 'table', rows: 4, comment: 'One row per order' },
    ]);
    expect((await conn.describeTable('sales', 'orders')).slice(0, 6)).toEqual([
      { name: 'id', type: 'INT' },
      { name: 'day', type: 'DATE' },
      { name: 'placed_at', type: 'DATETIME2(3)' },
      { name: 'channel', type: 'VARCHAR(20)' },
      { name: 'customer', type: 'NVARCHAR(100)' },
      { name: 'amount', type: 'DECIMAL(12,2)' },
    ]);
    await expect(conn.describeTable('hr', 'salaries')).rejects.toThrow(/SQL Server: there is no table or view hr\.salaries this login can read/);
    const sample = await conn.sampleRows('sales', 'orders', 2);
    expect(sample.rows).toHaveLength(2);
  });

  it('runs a query with parameters, in a transaction it rolls back, and gives values as the dashboards read them', async () => {
    const r = await ask('SELECT id, day, placed_at, channel, customer, amount, units, paid, @@TRANCOUNT AS open_transactions FROM sales.orders WHERE day >= {from:Date} AND channel IN ({cs:Array(String)}) ORDER BY id', {
      from: '2026-11-02',
      cs: ['web', 'phone'],
    });
    expect(r.columns.map((c) => c.type)).toEqual(['INTEGER', 'DATE', 'TIMESTAMP', 'VARCHAR', 'VARCHAR', 'NUMERIC', 'BIGINT', 'BOOLEAN', 'INTEGER']);
    expect(r.rows).toEqual([
      [3, '2026-11-02', '2026-11-02 21:05:00', 'web', 'José Núñez', 15.25, '9007199254740993', true, 1],
      [4, '2026-11-03', '2026-11-03 10:00:00', 'phone', null, 0, 2, true, 1],
    ]);
    const names = await ask("SELECT c.name, COUNT(*) AS orders FROM sales.orders o JOIN dbo.channels c ON c.code = o.channel WHERE c.name = {name:String} GROUP BY c.name", { name: 'Teléfono' });
    expect(names.rows).toEqual([['Teléfono', 1]]);
  });

  it('stops at the rows and the time the connection allows, and says what went wrong', async () => {
    const cut = await ask('SELECT id FROM sales.orders ORDER BY id', {}, { maxRows: 2 });
    expect(cut).toMatchObject({ rows: [[1], [2]], truncated: true });
    // Read without the platform's checks, to keep the server busy past the limit.
    await expect(conn.query('SELECT COUNT_BIG(*) FROM GENERATE_SERIES(1, 100000) a CROSS JOIN GENERATE_SERIES(1, 100000) b WHERE (a.value * b.value) % 7 = 3', { maxRows: 10, timeoutMs: 1_500 })).rejects.toThrow(
      /took longer than/,
    );
    await expect(conn.query('SELECT * FROM hr.salaries', { maxRows: 10, timeoutMs: 5_000 })).rejects.toThrow(/SQL Server: The SELECT permission was denied.*no access to that object/);
    await expect(conn.query('SELECT 1 AS a SELECT 2 AS b', { maxRows: 10, timeoutMs: 5_000 })).rejects.toThrow(/send one statement at a time/);
    await expect(ask('SELECT nope FROM sales.orders')).rejects.toThrow(/Invalid column name 'nope'\. Use describe_table/);
    // The connection is fine afterwards.
    expect((await ask('SELECT COUNT(*) AS n FROM sales.orders')).rows).toEqual([[4]]);
  }, 30_000);

  it('works through the platform: the dialect named to the assistant, checks, datasets built on others', async () => {
    const ws = new Workspace(world.services, ana);
    const info = await ws.info();
    expect(info.connections.find((c) => c.name === 'erp')).toMatchObject({ kind: 'sqlserver', sql_dialect: expect.stringMatching(/^SQL Server \(T-SQL\)\. Write every table with its schema/) });
    await expect(ws.runQuery({ connection: 'erp', sql: 'SELECT * FROM orders' })).rejects.toThrow(/Write the table orders with its schema, as sales\.orders/);
    await expect(ws.runQuery({ connection: 'erp', sql: 'SELECT * FROM hr.salaries' })).rejects.toThrow(/"hr" is not one of them/);
    await ws.saveDataset({ name: 'web_orders', connection: 'erp', sql: "SELECT id, amount FROM sales.orders WHERE channel = 'web' ORDER BY amount DESC" });
    // Read from inside another query, an ordered dataset gets the OFFSET SQL Server asks for.
    await ws.saveDataset({ name: 'web_total', connection: 'erp', sql: 'SELECT SUM(amount) AS total, COUNT(*) AS n FROM {{dataset:web_orders}} AS w' });
    expect((await ws.runDataset({ name: 'web_total' })).rows).toEqual([[135.75, 2]]);
    const tables = await ws.listTables({ connection: 'erp' });
    expect(tables.tables.map((t) => `${t.database}.${t.name}`)).toEqual(['dbo.channels', 'sales.daily', 'sales.orders']);
  }, 30_000);
});

describe('a plugin connector with T-SQL, without a server', () => {
  it('passes the types of the values to the plugin', async () => {
    const seen: unknown[] = [];
    const fake: PluginConnectorCode = {
      connect: () => ({
        databases: () => [],
        tables: () => [],
        columns: () => [],
        query: (sql, values, options) => {
          seen.push({ sql, values, types: options.types });
          return { columns: [], rows: [] };
        },
      }),
    };
    const k: PluginConnectorKind = { kind: 'fakesql', title: 'Fake', description: 'D.', schemes: ['fakesql'], example: 'fakesql://h/db', sql: 'tsql', placeholder: '@name', credentials: true, plugin: 'fake', port: 1 };
    const c = pluginConnector(k, fake, { url: 'fakesql://h/db', username: 'u', timeoutMs: 1_000, maxRows: 5, maxConcurrent: 1 }, 'pw');
    await c.query(checkTsqlSql('SELECT a FROM s.t WHERE d = {d:Date} AND n IN ({ns:Array(Int64)})', ['s']), { params: { d: '2026-01-01', ns: [1] }, maxRows: 5, timeoutMs: 1_000 });
    expect(seen).toEqual([{ sql: 'SELECT a FROM s.t WHERE d = @d AND n IN (@ns_0)', values: { d: '2026-01-01', ns_0: 1 }, types: { d: 'Date', ns_0: 'Int64' } }]);
  });
});
