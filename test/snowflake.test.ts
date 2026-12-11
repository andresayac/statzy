import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { importSPKI, jwtVerify } from 'jose';
import { createConnection } from '../src/admin.js';
import { authenticate, type Principal } from '../src/auth.js';
import { setPluginKinds } from '../src/connectors/kinds.js';
import { ConnectorPool } from '../src/connectors/pool.js';
import type { Connector } from '../src/connectors/types.js';
import { PluginRegistry } from '../src/plugins.js';
import { ServerPlugins } from '../src/server-plugins.js';
import { checkSnowflakeSql } from '../src/sql-guard.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, fakeFactory, type World } from './helpers.js';

/**
 * The Snowflake connector, a plugin that ships with the platform (FUE-13),
 * against a server made here that answers as Snowflake's SQL API (v2) is
 * documented to: tokens and key-pair JWTs, results as text with their types,
 * partitions, statements still running, cancelling, errors. It has not run
 * against a real Snowflake account.
 */

const plugin = (await import(pathToFileURL(resolve('plugins/snowflake/server/index.js')).href)) as {
  addressOf: (url: string) => Record<string, unknown>;
  credentialOf: (account: string, user: string, secret: string) => Record<string, unknown>;
  valueOf: (v: unknown, col: Record<string, unknown>) => unknown;
  bindingOf: (type: string | undefined, value: unknown) => Record<string, unknown>;
};

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const PUBLIC_PEM = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const FINGERPRINT = `SHA256:${createHash('sha256').update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('base64')}`;
const PAT = 'pat-0123456789abcdef';

const ORDERS_TYPES = [
  { name: 'ID', type: 'fixed', scale: 0 },
  { name: 'DAY', type: 'date' },
  { name: 'PLACED_AT', type: 'timestamp_ntz' },
  { name: 'AMOUNT', type: 'fixed', scale: 2 },
  { name: 'UNITS', type: 'fixed', scale: 0 },
  { name: 'PAID', type: 'boolean' },
  { name: 'CHANNEL', type: 'text' },
];
const ORDERS = [
  ['1', '20758', '1793524500.123000000', '120.50', '3', 'true', 'web'],
  ['2', '20759', '1793644800.000000000', '80.00', '1', 'false', 'shop'],
  ['3', '20759', '1793653500.000000000', '15.25', '9007199254740993', 'true', 'web'],
];

/** A Snowflake SQL API, as documented: what it was asked is kept for the tests. */
async function startSnowflake() {
  const asked: { statement: string; bindings: Record<string, { type: string; value: string | null }>; database: string; warehouse?: string; auth: string }[] = [];
  const cancelled: string[] = [];
  /** The further partitions read, by statement. */
  const pages: string[] = [];
  const publicKey = await importSPKI(PUBLIC_PEM, 'RS256');
  const read = (req: IncomingMessage) => new Promise<string>((done) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => done(raw));
  });
  const server: Server = createServer((req, res) => {
    void (async () => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      // Signed in with the token, or a JWT the user's public key verifies, naming the account and user.
      const auth = String(req.headers['authorization'] ?? '').replace(/^Bearer /, '');
      const kind = String(req.headers['x-snowflake-authorization-token-type'] ?? '');
      if (kind === 'PROGRAMMATIC_ACCESS_TOKEN' ? auth !== PAT : kind !== 'KEYPAIR_JWT') return send(401, { code: '390144', message: 'JWT token is invalid.' });
      if (kind === 'KEYPAIR_JWT') {
        try {
          const { payload } = await jwtVerify(auth, publicKey, { issuer: `MYORG-ACCT.READER.${FINGERPRINT}`, subject: 'MYORG-ACCT.READER' });
          if (!payload.exp) throw new Error('no expiry');
        } catch {
          return send(401, { code: '390144', message: 'JWT token is invalid.' });
        }
      }
      const url = new URL(req.url ?? '/', 'http://x');
      const handle = /^\/api\/v2\/statements\/([^/]+)(\/cancel)?$/.exec(url.pathname);
      if (handle?.[2]) {
        cancelled.push(handle[1]!);
        return send(200, { code: '000604', message: 'Statement aborted.' });
      }
      if (handle && req.method === 'GET') {
        if (handle[1] === 'slow') return send(202, { code: '333334', statementHandle: 'slow' });
        if (handle[1] === 'many' && url.searchParams.get('partition') === '1') {
          pages.push('many');
          return send(200, { data: [['3']] });
        }
        return send(404, { message: 'no such statement' });
      }
      if (url.pathname !== '/api/v2/statements' || req.method !== 'POST') return send(404, { message: 'not found' });
      const body = JSON.parse(await read(req)) as { statement: string; bindings?: Record<string, { type: string; value: string | null }>; database: string; warehouse?: string };
      asked.push({ statement: body.statement, bindings: body.bindings ?? {}, database: body.database, ...(body.warehouse ? { warehouse: body.warehouse } : {}), auth: kind });
      const result = (rowType: Record<string, unknown>[], data: (string | null)[][], partitions = 1, statementHandle = 'h1') =>
        send(200, { code: '090001', statementHandle, resultSetMetaData: { numRows: data.length, format: 'jsonv2', rowType, partitionInfo: Array.from({ length: partitions }, () => ({ rowCount: 1 })) }, data });
      const s = body.statement;
      if (s.includes('information_schema.schemata')) return result([{ name: 'SCHEMA_NAME', type: 'text' }], [['SALES'], ['SHOP']]);
      if (s.includes('information_schema.tables')) {
        const wanted = Object.values(body.bindings ?? {}).map((b) => b.value);
        return result(
          [{ name: 'TABLE_SCHEMA', type: 'text' }, { name: 'TABLE_NAME', type: 'text' }, { name: 'TABLE_TYPE', type: 'text' }, { name: 'ROW_COUNT', type: 'fixed', scale: 0 }, { name: 'COMMENT', type: 'text' }],
          [['SALES', 'ORDERS', 'BASE TABLE', '3', 'One row per order'], ['SALES', 'DAILY', 'VIEW', null, null], ['SHOP', 'CUSTOMERS', 'BASE TABLE', '10', null]].filter((r) => wanted.includes(r[0]!)),
        );
      }
      if (s.includes('information_schema.columns')) {
        const [schema, table] = Object.values(body.bindings ?? {}).map((b) => b.value);
        const rows = schema === 'SALES' && table === 'ORDERS' ? [['ID', 'NUMBER', '38', '0', null, null], ['AMOUNT', 'NUMBER', '12', '2', null, 'Order amount'], ['CHANNEL', 'TEXT', null, null, '20', null]] : [];
        return result(['COLUMN_NAME', 'DATA_TYPE', 'NUMERIC_PRECISION', 'NUMERIC_SCALE', 'CHARACTER_MAXIMUM_LENGTH', 'COMMENT'].map((name, i) => ({ name, type: i >= 2 && i <= 4 ? 'fixed' : 'text', scale: 0 })), rows);
      }
      if (s.includes('SLOW')) return send(202, { code: '333334', message: 'Asynchronous execution in progress.', statementHandle: 'slow' });
      if (s.includes('MANY')) return result([{ name: 'N', type: 'fixed', scale: 0 }], [['1'], ['2']], 2, 'many');
      if (/nope/i.test(s)) return send(422, { code: '000904', sqlState: '42000', message: "SQL compilation error: error line 1 at position 7\ninvalid identifier 'NOPE'" });
      if (s.includes('TYPES')) {
        return result(
          [{ name: 'T', type: 'time' }, { name: 'TZ', type: 'timestamp_tz' }, { name: 'V', type: 'variant' }, { name: 'B', type: 'binary' }, { name: 'R', type: 'real' }],
          [['3600.500000000', '1793524500.000000000 1500', '{"a":1}', '01ff', '0.25']],
        );
      }
      // The orders, filtered by the values bound to it.
      const values = Object.values(body.bindings ?? {}).map((b) => b.value);
      const rows = ORDERS.filter((r) => (values[0] ? Number(r[1]) >= (Date.parse(values[0]) / 86_400_000) : true) && (values.length > 1 ? values.slice(1).includes(r[6]!) : true));
      return result(ORDERS_TYPES, rows);
    })();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    cancelled,
    pages,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

afterAll(() => setPluginKinds([]));

describe('a Snowflake address and credential', () => {
  it('names the account and one database, with its warehouse and role', () => {
    expect(plugin.addressOf('snowflake://myorg-acct/ANALYTICS?warehouse=REPORTING&role=READER')).toEqual({
      account: 'myorg-acct',
      database: 'ANALYTICS',
      warehouse: 'REPORTING',
      role: 'READER',
      endpoint: 'https://myorg-acct.snowflakecomputing.com',
    });
    expect(() => plugin.addressOf('snowflake://myorg-acct')).toThrow(/name one database after the account/);
    expect(() => plugin.addressOf('snowflake://myorg-acct/DB?schema=x')).toThrow(/does not know: schema/);
    expect(() => plugin.addressOf('snowflake://myorg-acct/DB?endpoint=http://intranet.example')).toThrow(/https address/);
    expect(() => plugin.addressOf('snowflake://u:p@myorg-acct/DB')).toThrow(/own fields/);
  });

  it('takes a programmatic access token, or a private key whose JWT names the account, the user and the key', () => {
    expect(plugin.credentialOf('myorg-acct', 'reader', PAT)).toEqual({ kind: 'token', token: PAT });
    expect(plugin.credentialOf('xy12345.eu-west-1', 'reader', PRIVATE_PEM)).toMatchObject({ kind: 'keypair', issuer: `XY12345.READER.${FINGERPRINT}`, subject: 'XY12345.READER' });
    expect(() => plugin.credentialOf('a', 'u', '')).toThrow(/programmatic access token, or its private key/);
    expect(() => plugin.credentialOf('a', 'u', '-----BEGIN ENCRYPTED PRIVATE KEY-----\nx')).toThrow(/encrypted/);
    expect(() => plugin.credentialOf('a', 'u', '-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----')).toThrow(/could not be read/);
  });

  it('reads values as the SQL API writes them, and binds each with its type', () => {
    expect(plugin.valueOf('20758', { type: 'date' })).toBe('2026-11-01');
    expect(plugin.valueOf('1793524500.123000000', { type: 'timestamp_ntz' })).toBe('2026-11-01 09:15:00.123');
    expect(plugin.valueOf('1793524500.000000000 1500', { type: 'timestamp_tz' })).toBe('2026-11-01 10:15:00+01:00');
    expect(plugin.valueOf('3600.500000000', { type: 'time' })).toBe('01:00:00.5');
    // Before 1970 the seconds count back: -1.5 s is 23:59:58.5 of the day before.
    expect(plugin.valueOf('-1.500000000', { type: 'timestamp_ntz' })).toBe('1969-12-31 23:59:58.5');
    expect(plugin.valueOf('-0.250000000', { type: 'timestamp_ntz' })).toBe('1969-12-31 23:59:59.75');
    expect(plugin.valueOf('-86400.000000000', { type: 'timestamp_ntz' })).toBe('1969-12-31 00:00:00');
    expect(plugin.valueOf('-1.500000000 1500', { type: 'timestamp_tz' })).toBe('1970-01-01 00:59:58.5+01:00');
    expect(plugin.valueOf('9007199254740993', { type: 'fixed', scale: 0 })).toBe('9007199254740993');
    expect(plugin.valueOf('120.50', { type: 'fixed', scale: 2 })).toBe(120.5);
    expect(plugin.bindingOf('Date', '2026-11-01')).toEqual({ type: 'TEXT', value: '2026-11-01' });
    expect(plugin.bindingOf('Int64', 3)).toEqual({ type: 'FIXED', value: '3' });
    expect(plugin.bindingOf('Float64', 0.5)).toEqual({ type: 'REAL', value: '0.5' });
    expect(plugin.bindingOf('String', null)).toEqual({ type: 'TEXT', value: null });
  });
});

describe('Snowflake connector, against its SQL API', () => {
  let api: Awaited<ReturnType<typeof startSnowflake>>;
  let conn: Connector;
  let world: World;
  let ana: Principal;
  let url = '';
  const ask = (sql: string, params: Record<string, unknown> = {}, more: { maxRows?: number; maxBytes?: number; timeoutMs?: number; signal?: AbortSignal } = {}) =>
    conn.query(checkSnowflakeSql(sql, ['SALES']), {
      params,
      maxRows: more.maxRows ?? 1000,
      timeoutMs: more.timeoutMs ?? 5_000,
      ...(more.maxBytes ? { maxBytes: more.maxBytes } : {}),
      ...(more.signal ? { signal: more.signal } : {}),
    });

  beforeAll(async () => {
    api = await startSnowflake();
    url = `snowflake://myorg-acct/ANALYTICS?warehouse=REPORTING&endpoint=${api.url}`;
    const registry = PluginRegistry.load(resolve('plugins'), () => undefined);
    const server = (await ServerPlugins.load(registry, ['snowflake'], () => undefined)).register();
    conn = server.factories()['snowflake']!({ url, username: 'reader', timeoutMs: 5_000, maxRows: 1000, maxConcurrent: 2, databases: ['SALES'] }, PRIVATE_PEM);
    world = await buildWorld();
    world.services = { ...world.services, serverPlugins: server, pool: new ConnectorPool({ clickhouse: fakeFactory(world.calls), ...server.factories() }, world.services.pool.box) };
    await createConnection(world.db, world.services.pool.box, { team: 'demo/spain', name: 'snow', kind: 'snowflake', url, username: 'reader', password: PAT, databases: ['SALES'] });
    ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  });

  afterAll(async () => {
    await conn?.close();
    await world?.services.pool.closeAll();
    await world?.db.close();
    await api?.close();
  });

  it('lists the schemas, tables and columns the role can see, signing in with the key pair', async () => {
    expect(await conn.listDatabases()).toEqual(['SALES', 'SHOP']);
    expect(api.asked.at(-1)).toMatchObject({ database: 'ANALYTICS', warehouse: 'REPORTING', auth: 'KEYPAIR_JWT', statement: expect.stringContaining('ANALYTICS.information_schema.schemata') });
    expect(await conn.listTables(['SALES'])).toEqual([
      { database: 'SALES', name: 'ORDERS', engine: 'table', rows: 3, comment: 'One row per order' },
      { database: 'SALES', name: 'DAILY', engine: 'view', rows: null, comment: '' },
    ]);
    expect(await conn.describeTable('SALES', 'ORDERS')).toEqual([
      { name: 'ID', type: 'NUMBER(38,0)' },
      { name: 'AMOUNT', type: 'NUMBER(12,2)', comment: 'Order amount' },
      { name: 'CHANNEL', type: 'VARCHAR(20)' },
    ]);
    await expect(conn.describeTable('SALES', 'MISSING')).rejects.toThrow(/Snowflake: there is no table SALES\.MISSING/);
  });

  it('runs a query with its values bound in order, and gives values as the dashboards read them', async () => {
    const r = await ask('SELECT * FROM sales.orders WHERE day >= {from:Date} AND channel IN ({cs:Array(String)})', { from: '2026-11-01', cs: ['web', 'phone'] });
    expect(api.asked.at(-1)).toMatchObject({
      statement: 'SELECT * FROM sales.orders WHERE day >= ? AND channel IN (?, ?)',
      bindings: { '1': { type: 'TEXT', value: '2026-11-01' }, '2': { type: 'TEXT', value: 'web' }, '3': { type: 'TEXT', value: 'phone' } },
    });
    expect(r.columns.map((c) => c.type)).toEqual(['BIGINT', 'DATE', 'TIMESTAMP', 'NUMERIC', 'BIGINT', 'BOOLEAN', 'VARCHAR']);
    expect(r.rows).toEqual([
      [1, '2026-11-01', '2026-11-01 09:15:00.123', 120.5, 3, true, 'web'],
      [3, '2026-11-02', '2026-11-02 21:05:00', 15.25, '9007199254740993', true, 'web'],
    ]);
    const types = await ask('SELECT TYPES FROM sales.orders');
    expect(types.rows).toEqual([['01:00:00.5', '2026-11-01 10:15:00+01:00', '{"a":1}', '0x01ff', 0.25]]);
  });

  it('reads further partitions only up to the rows kept, and stops a statement still running', async () => {
    expect((await ask('SELECT MANY FROM sales.orders')).rows).toEqual([[1], [2], [3]]);
    expect(await ask('SELECT MANY FROM sales.orders', {}, { maxRows: 1 })).toMatchObject({ rows: [[1]], truncated: true });
    // Past the bytes kept, no further partition is read at all.
    const read = api.pages.length;
    expect(await ask('SELECT MANY FROM sales.orders', {}, { maxBytes: 5 })).toMatchObject({ rows: [[1]], truncated: true });
    expect(api.pages.length).toBe(read);
    await expect(ask('SELECT SLOW FROM sales.orders', {}, { timeoutMs: 1_000 })).rejects.toThrow(/took longer than/);
    // Snowflake is told to stop it, without waiting for its answer.
    await vi.waitFor(() => expect(api.cancelled).toContain('slow'));
    await expect(ask('SELECT nope FROM sales.orders')).rejects.toThrow(/invalid identifier 'NOPE'\. Use describe_table/);
  });

  it('works through the platform: a token, the dialect named to the assistant, the checks', async () => {
    const ws = new Workspace(world.services, ana);
    const info = await ws.info();
    expect(info.connections.find((c) => c.name === 'snow')).toMatchObject({ kind: 'snowflake', sql_dialect: expect.stringMatching(/^Snowflake\. Snowflake SQL\. Write tables as schema\.table/) });
    const r = await ws.runQuery({ connection: 'snow', sql: 'SELECT * FROM sales.orders WHERE day >= {from:Date}', params: { from: '2026-11-02' } });
    expect(r.rows).toHaveLength(2);
    expect(api.asked.at(-1)!.auth).toBe('PROGRAMMATIC_ACCESS_TOKEN');
    await expect(ws.runQuery({ connection: 'snow', sql: 'SELECT * FROM shop.customers' })).rejects.toThrow(/"SHOP" is not one of them/);
    await expect(ws.runQuery({ connection: 'snow', sql: 'SELECT $1 FROM @stage' })).rejects.toThrow(/Stages/);
  });
});
