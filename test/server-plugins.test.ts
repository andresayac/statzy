import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { connectionKind, connectionUrl, createConnection, createToken, getConnection, setPluginEnabled } from '../src/admin.js';
import { authenticate, type Principal } from '../src/auth.js';
import { setPluginKinds, type PluginConnectorKind } from '../src/connectors/kinds.js';
import { ConnectorPool } from '../src/connectors/pool.js';
import type { QuerySlots } from '../src/connectors/slots.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { MailMessage } from '../src/mail.js';
import { PluginRegistry } from '../src/plugins.js';
import { Schedules } from '../src/schedules/service.js';
import { bindValues, pluginConnector, ServerPlugins, type PluginConnectorCode } from '../src/server-plugins.js';
import { Workspace } from '../src/workspace.js';
import { readFirstSheet } from '../src/xlsx.js';
import { buildWorld, DATASET, fakeFactory, PASSWORD, sampleDashboard, type World } from './helpers.js';

/**
 * Plugins that add themes, connectors and download formats (CMP-9): what a
 * manifest may declare, the server code only for the plugins allowed, the
 * limits the platform keeps around a plugin's connector, and the plugins that
 * ship with it (sqlite, excel, themes) at work through the platform.
 */

const folders: string[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  folders.push(dir);
  return dir;
};
const writePlugin = (root: string, manifest: Record<string, unknown>, files: Record<string, string> = {}) => {
  const dir = join(root, String(manifest['name']));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ version: '1.0.0', title: String(manifest['name']), description: 'A test plugin.', ...manifest }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
};
const theme = (accent = '#0b5cad') => ({ accent, palette: ['#0b5cad', '#ef8a17', '#1b998b'], font: 'system', display: 'body', radius: 6, cards: 'border', tables: 'lines' });
const format = (id: string) => ({ id, title: id.toUpperCase(), extension: id, contentType: 'text/plain' });
const connector = (kind: string, schemes = [kind]) => ({ kind, title: kind, description: 'A test database.', schemes, example: `${schemes[0]}:x`, sql: 'postgres', placeholder: '?' });

afterAll(() => {
  setPluginKinds([]);
  for (const dir of folders) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('a plugin’s manifest', () => {
  it('may add themes, connectors and formats besides components, and is checked for each', () => {
    const root = tempDir('plugins-');
    writePlugin(root, { name: 'looks', themes: [{ id: 'calm', name: 'Calm', tokens: theme() }] });
    writePlugin(root, { name: 'pale', themes: [{ id: 'pale', name: 'Pale', tokens: theme('#ffee00') }] });
    writePlugin(root, { name: 'drawless', components: [{ tag: 'pt-drawless', title: 'D', description: 'D.', attributes: {}, example: '<pt-drawless></pt-drawless>' }] });
    writePlugin(root, { name: 'codeless', formats: [format('tsv')] });
    writePlugin(root, { name: 'grabby', server: 'server/index.js', connectors: [connector('postgres', ['pg2'])] }, { 'server/index.js': '' });
    writePlugin(root, { name: 'again', server: 'server/index.js', formats: [format('csv')] }, { 'server/index.js': '' });
    writePlugin(root, { name: 'empty' });
    writePlugin(root, { name: 'twin-a', server: 'server/index.js', connectors: [connector('ducks', ['duck'])] }, { 'server/index.js': '' });
    writePlugin(root, { name: 'twin-b', server: 'server/index.js', connectors: [connector('geese', ['duck'])] }, { 'server/index.js': '' });
    writePlugin(root, { name: 'lost', themes: [{ id: 'calm', name: 'Calm', tokens: theme() }], translations: { es: { themes: { stormy: { name: 'Tormenta' } } } } });
    writePlugin(root, { name: 'tongue', themes: [{ id: 'calm', name: 'Calm', tokens: theme() }], translations: { spanish: { title: 'Temas' } } });
    // Server code beside the manifest: what it imports from there would be sent to browsers.
    writePlugin(root, { name: 'flat', server: 'index.js', formats: [format('tsv')] }, { 'index.js': '' });
    // DuckDB's checks are only safe in the platform's own sandbox, so a plugin cannot borrow them.
    writePlugin(root, { name: 'ducky', server: 'server/index.js', connectors: [{ ...connector('quack'), sql: 'duckdb' }] }, { 'server/index.js': '' });
    // One tag twice, or one scheme in two of its connectors: which would win is not for the plugin to leave open.
    const dial = { tag: 'pt-doubled', title: 'D', description: 'D.', attributes: {}, example: '<pt-doubled></pt-doubled>' };
    writePlugin(root, { name: 'doubled', entry: 'index.js', components: [dial, dial] }, { 'index.js': '' });
    writePlugin(root, { name: 'forked', server: 'server/index.js', connectors: [connector('forka', ['fork']), connector('forkb', ['fork'])] }, { 'server/index.js': '' });
    const log: string[] = [];
    const registry = PluginRegistry.load(root, (m) => log.push(m));
    expect(registry.list().map((p) => p.name)).toEqual(['looks', 'twin-a']);
    const why = (name: string) => log.find((m) => m.includes(`"${name}"`)) ?? '';
    expect(why('pale')).toMatch(/theme pale: The accent #ffee00 is too light/);
    expect(why('drawless')).toMatch(/components need an "entry"/);
    expect(why('codeless')).toMatch(/connectors and formats need a "server" module/);
    expect(why('grabby')).toMatch(/connector postgres: the platform has that kind itself/);
    expect(why('again')).toMatch(/format csv: the platform has that format itself/);
    expect(why('empty')).toMatch(/it adds nothing/);
    expect(why('flat')).toMatch(/server file index.js must be in a folder of its own, such as server\/index.js/);
    expect(why('twin-b')).toMatch(/the scheme duck is already another plugin's/);
    expect(why('ducky')).toMatch(/sql/);
    expect(why('doubled')).toMatch(/component pt-doubled is there twice/);
    expect(why('forked')).toMatch(/the scheme fork is in two of its connectors/);
    // Why each was skipped stays with the registry, for the admin page.
    expect(registry.skipped('flat')).toMatch(/folder of its own/);
    expect(registry.skipped('looks')).toBeUndefined();
    // Translations name parts the plugin has, by language code.
    expect(why('lost')).toMatch(/translations\.es\.themes: it has no theme stormy/);
    expect(why('tongue')).toMatch(/translations/);
    // Themes are for organizations to add; a plugin without components loads no script in the frame.
    expect(registry.themes()).toEqual([expect.objectContaining({ plugin: 'looks', id: 'calm', name: 'Calm', tokens: theme() })]);
    expect(registry.scriptsFor(['looks', 'twin-a'])).toEqual([]);
    // Its server code is never sent to browsers.
    expect(registry.isServerFile('twin-a', 'server/index.js')).toBe(true);
    expect(registry.isServerFile('twin-a', 'plugin.json')).toBe(false);
  });

  it('the ones that ship with the platform load: their themes pass, their code is in a folder of its own', () => {
    const registry = PluginRegistry.load(resolve('plugins'), () => undefined);
    expect(registry.themes().map((t) => t.id)).toEqual(['newsprint', 'harbor', 'ledger']);
    expect(registry.get('sqlite')).toMatchObject({ server: 'server/index.js', connectors: [{ kind: 'sqlite', credentials: false, sql: 'postgres' }] });
    expect(registry.get('excel')).toMatchObject({ server: 'server/index.js', formats: [{ id: 'xlsx', extension: 'xlsx' }] });
    expect(registry.get('sqlserver')).toMatchObject({ server: 'server/index.js', connectors: [{ kind: 'sqlserver', sql: 'tsql', placeholder: '@name', port: 1433, schemes: ['sqlserver', 'mssql'] }] });
    // People read them in Spanish too; the assistant reads the manifest's own texts.
    for (const p of registry.list()) expect(p.translations?.['es']?.title, p.name).toBeTruthy();
    expect(registry.themes().find((t) => t.id === 'ledger')).toMatchObject({ name: 'Ledger', texts: { es: { name: 'Libro de cuentas' } }, pluginTexts: { es: { title: 'Temas' } } });
    expect(registry.isServerFile('sqlite', 'server/reader.js')).toBe(true);
  });
});

describe('a plugin’s server code', () => {
  it('runs only for the plugins allowed, and only when it exports what its manifest declares', async () => {
    const root = tempDir('plugins-');
    const tsv = 'export const formats = { tsv: { write: ({ columns, rows }) => [columns.map((c) => c.name).join("\\t"), ...rows.map((r) => r.join("\\t"))].join("\\n") } };';
    writePlugin(root, { name: 'tabs', server: 'server/index.js', formats: [format('tsv')] }, { 'server/index.js': tsv });
    writePlugin(root, { name: 'liar', server: 'server/index.js', formats: [format('json')] }, { 'server/index.js': 'export const formats = {};' });
    writePlugin(root, { name: 'broken', server: 'server/index.js', formats: [format('yaml')] }, { 'server/index.js': 'this is not JavaScript' });
    writePlugin(root, { name: 'plain', themes: [{ id: 'plain', name: 'Plain', tokens: theme() }] });
    const registry = PluginRegistry.load(root, () => undefined);

    const log: string[] = [];
    const none = await ServerPlugins.load(registry, [], (m) => log.push(m));
    expect(none.formats).toEqual([]);
    expect(log.join('\n')).toMatch(/"tabs": its server code is not loaded \(not in SERVER_PLUGINS\)/);

    log.length = 0;
    const loaded = await ServerPlugins.load(registry, ['tabs', 'liar', 'broken', 'nope', 'plain'], (m) => log.push(m));
    // A name that loads nothing is said.
    expect(log.find((m) => m.includes('"nope"'))).toMatch(/not a loaded plugin/);
    expect(log.find((m) => m.includes('"plain"'))).toMatch(/has no server code/);
    expect(loaded.formats.map((f) => f.id)).toEqual(['tsv']);
    expect(log.find((m) => m.includes('"liar"'))).toMatch(/does not export formats\.json\.write/);
    expect(log.find((m) => m.includes('"broken"'))).toMatch(/did not load/);
    const file = await loaded.write('tsv', { title: 'T', columns: [{ name: 'a' }, { name: 'b' }], rows: [[1, 'x']], locale: 'en-US' });
    expect(new TextDecoder().decode(file)).toBe('a\tb\n1\tx');
    await expect(loaded.write('nope', { title: 'T', columns: [], rows: [], locale: 'en-US' })).rejects.toMatchObject({ code: 'format.unknown' });
  });
});

describe('values in a plugin connector’s SQL', () => {
  const sql = "SELECT * FROM t WHERE a = {a:String} AND b IN ({ids:Array(UInt32)}) AND note = 'x {a:String}'";
  it('are bound by the platform in the driver’s own way, never inside a text', () => {
    expect(bindValues(sql, 'postgres', '?', { a: 'x', ids: [1, 2] })).toEqual({
      text: "SELECT * FROM t WHERE a = ? AND b IN (?, ?) AND note = 'x {a:String}'",
      values: ['x', 1, 2],
      types: ['String', 'UInt32', 'UInt32'],
    });
    expect(bindValues(sql, 'postgres', '$1', { a: 'x', ids: [1, 2] }).text).toBe("SELECT * FROM t WHERE a = $1 AND b IN ($2, $3) AND note = 'x {a:String}'");
    expect(bindValues(sql, 'postgres', ':name', { a: 'x', ids: [7] })).toEqual({
      text: "SELECT * FROM t WHERE a = :a AND b IN (:ids_0) AND note = 'x {a:String}'",
      values: { a: 'x', ids_0: 7 },
      types: { a: 'String', ids_0: 'UInt32' },
    });
    // SQL Server's: @name, read as T-SQL ([names] and N'texts' are not placeholders).
    expect(bindValues("SELECT [{x:Date}], N'{y:Date}' FROM s.t WHERE d >= {from:Nullable(Date)} AND c IN ({cs:Array(String)})", 'tsql', '@name', { from: '2026-11-01', cs: ['a', 'b'] })).toEqual({
      text: "SELECT [{x:Date}], N'{y:Date}' FROM s.t WHERE d >= @from AND c IN (@cs_0, @cs_1)",
      values: { from: '2026-11-01', cs_0: 'a', cs_1: 'b' },
      types: { from: 'Date', cs_0: 'String', cs_1: 'String' },
    });
    // An empty list matches nothing instead of failing.
    expect(bindValues(sql, 'postgres', '?', { a: 'x', ids: [] }).values).toEqual(['x', null]);
  });
});

describe('a plugin’s connector', () => {
  const kind: PluginConnectorKind = {
    kind: 'fake',
    title: 'Fake DB',
    description: 'A database for the test.',
    schemes: ['fake'],
    example: 'fake:x',
    sql: 'postgres',
    placeholder: '?',
    credentials: true,
    plugin: 'fake',
  };
  const seen: { sql: string; values: unknown; maxRows: number; types?: unknown; maxBytes?: number }[] = [];
  let aborted = false;
  const code: PluginConnectorCode = {
    connect: () => ({
      databases: () => ['main'],
      tables: () => [{ database: 'main', name: 't' }],
      columns: () => [{ name: 'n', type: 'INTEGER' }],
      async query(sql, values, options) {
        seen.push({ sql, values, maxRows: options.maxRows, types: options.types, maxBytes: options.maxBytes });
        if (sql.includes('slow')) {
          options.signal.addEventListener('abort', () => (aborted = true));
          await new Promise((r) => setTimeout(r, 5_000));
        }
        if (sql.includes('boom')) throw new Error('no such table: boom\n    at somewhere (file.js:1:1)');
        return { columns: [{ name: 'n', type: 'INTEGER' }, { name: 'raw', type: 'BLOB' }], rows: Array.from({ length: 10 }, (_, i) => [BigInt(i), new Uint8Array([1, 255]), 'one too many']) };
      },
    }),
  };
  const conn = pluginConnector(kind, code, { url: 'fake:x', username: 'u', timeoutMs: 1_000, maxRows: 5, maxConcurrent: 2, databases: ['main'] }, 'pw');

  it('is held to the connection’s rows and bytes, with values the platform can keep', async () => {
    const r = await conn.query('SELECT n FROM t WHERE n > {min:UInt32}', { params: { min: 1 }, maxRows: 100, timeoutMs: 1_000 });
    // Asked for one row past the limit, to tell a cut answer.
    expect(seen.at(-1)).toEqual({ sql: 'SELECT n FROM t WHERE n > ?', values: [1], maxRows: 6, types: ['UInt32'], maxBytes: 20 * 1024 * 1024 });
    expect(r).toMatchObject({ truncated: true, columns: [{ name: 'n', type: 'INTEGER' }, { name: 'raw', type: 'BLOB' }] });
    expect(r.rows).toHaveLength(5);
    expect(r.rows[0]).toEqual([0, '0x01ff']);
    const small = await conn.query('SELECT n FROM t', { maxRows: 100, maxBytes: 30, timeoutMs: 1_000 });
    expect(small.truncated).toBe(true);
    expect(small.rows.length).toBeLessThan(5);
    await conn.sampleRows('main', 't', 3);
    expect(seen.at(-1)!.sql).toBe('SELECT * FROM "main"."t" LIMIT 3');
    // SQL Server has TOP, and [names].
    const tsql = pluginConnector({ ...kind, sql: 'tsql', placeholder: '@name' }, code, { url: 'fake:x', username: 'u', timeoutMs: 1_000, maxRows: 5, maxConcurrent: 2 }, 'pw');
    await tsql.sampleRows('dbo', 'odd]name', 3);
    expect(seen.at(-1)!.sql).toBe('SELECT TOP (3) * FROM [dbo].[odd]]name]');
    expect(await conn.listTables(['main'])).toEqual([{ database: 'main', name: 't', engine: '', rows: null, comment: '' }]);
  });

  it('is told the bytes kept, to stop reading there, and takes a place among the connection’s queries in every process', async () => {
    const taken: { id: string; size: number }[] = [];
    const slots = {
      run: async <T>(id: string, request: { size: number }, fn: () => Promise<T>) => {
        taken.push({ id, size: request.size });
        return fn();
      },
    } as unknown as QuerySlots;
    const shared = pluginConnector(kind, code, { url: 'fake:x', username: 'u', timeoutMs: 1_000, maxRows: 5, maxConcurrent: 2, databases: ['main'] }, 'pw', { connectionId: 'c1', slots });
    await shared.query('SELECT n FROM t', { maxRows: 3, maxBytes: 1234, timeoutMs: 1_000 });
    expect(seen.at(-1)).toMatchObject({ maxBytes: 1234 });
    await shared.listDatabases();
    expect(taken).toEqual([
      { id: 'c1', size: 2 },
      { id: 'c1', size: 2 },
    ]);
  });

  it('stops waiting at the time limit, and says what went wrong in words', async () => {
    await expect(conn.query('SELECT slow', { maxRows: 5, timeoutMs: 1_000 })).rejects.toThrow(/took longer than 1 s/);
    expect(aborted).toBe(true);
    await expect(conn.query('SELECT boom', { maxRows: 5, timeoutMs: 1_000 })).rejects.toMatchObject({ message: 'Fake DB: no such table: boom' });
  });
});

describe('the plugins that ship with the platform, at work', () => {
  let world: World;
  let app: Hono;
  let ana: Principal;
  const outbox: MailMessage[] = [];

  beforeAll(async () => {
    // A SQLite file in the folder the server may open.
    const dir = tempDir('sqlite-');
    process.env['SQLITE_DIR'] = dir;
    const db = new DatabaseSync(join(dir, 'shop.db'));
    db.exec('CREATE TABLE sales (day DATE, brand TEXT, leads INTEGER, spend REAL)');
    const add = db.prepare('INSERT INTO sales VALUES (?, ?, ?, ?)');
    for (const row of [
      ['2026-12-01', 'North', 10, 50.5],
      ['2026-12-01', 'South', 4, 20],
      ['2026-12-02', 'North', 12, 61.25],
    ] as const)
      add.run(...row);
    db.close();

    const registry = PluginRegistry.load(resolve('plugins'), () => undefined);
    const server = (await ServerPlugins.load(registry, ['excel', 'sqlite'], () => undefined)).register();
    world = await buildWorld();
    world.services = {
      ...world.services,
      plugins: registry,
      serverPlugins: server,
      pool: new ConnectorPool({ clickhouse: fakeFactory(world.calls), ...server.factories() }, world.services.pool.box),
    };
    ana = (await authenticate(world.db, world.tokens.anaSpain))!;
    await new Workspace(world.services, ana).saveDataset(DATASET);
    const boards = new Dashboards(world.services, ana);
    const saved = await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
    await boards.publish('sales', 'team', saved.version);
    app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  });
  afterAll(async () => {
    await world?.services.pool.closeAll();
    await world?.db.close();
    delete process.env['SQLITE_DIR'];
  });

  it('a SQLite file is a connection without user or password, read with the platform’s checks', async () => {
    expect(connectionUrl('sqlite:shop.db')).toBe('sqlite:shop.db');
    expect(connectionKind('sqlite:shop.db')).toBe('sqlite');
    expect(() => connectionUrl('ftp://x')).toThrow(/sqlite: \(SQLite\)/);
    await createConnection(world.db, world.services.pool.box, { team: 'demo/spain', name: 'shop', kind: 'sqlite', url: 'sqlite:shop.db', username: '', password: '', databases: ['main'] });
    const ws = new Workspace(world.services, ana);
    const info = await ws.info();
    expect(info.connections.find((c) => c.name === 'shop')).toMatchObject({ kind: 'sqlite', sql_dialect: expect.stringMatching(/^SQLite \(checked as PostgreSQL\)\. Its SQL is SQLite's/) });
    expect((await ws.listTables({ connection: 'shop' })).tables).toEqual([expect.objectContaining({ name: 'sales' })]);
    const r = await ws.runQuery({
      connection: 'shop',
      sql: "SELECT brand, sum(leads) AS leads, strftime('%Y-%m', day) AS month FROM sales WHERE day >= {from:Date} GROUP BY brand ORDER BY brand",
      params: { from: '2026-12-01' },
    });
    expect(r).toMatchObject({ columns: [{ name: 'brand' }, { name: 'leads', type: 'INTEGER' }, { name: 'month' }], rows: [['North', 22, '2026-12'], ['South', 4, '2026-12']] });
    // Only reads: the platform refuses the rest before the file is touched, and the file is open read-only anyway.
    await expect(ws.runQuery({ connection: 'shop', sql: 'DELETE FROM sales' })).rejects.toThrow(/SELECT/);
    await expect(ws.runQuery({ connection: 'shop', sql: 'SELECT * FROM nowhere' })).rejects.toThrow(/SQLite: no such table: nowhere/);
    // A 64-bit integer past what a number holds exactly comes as text; the rest stay numbers.
    expect(await ws.runQuery({ connection: 'shop', sql: 'SELECT 9007199254740993 AS big, 7 AS small' })).toMatchObject({
      columns: [{ name: 'big', type: 'INTEGER' }, { name: 'small', type: 'INTEGER' }],
      rows: [['9007199254740993', 7]],
    });
  });

  it('a SQLite file stays inside its folder; a reader ends when stopped, cut short or idle, and a missing table is said', async () => {
    type Reader = {
      query(sql: string, values: unknown[], options: { maxRows: number; maxBytes?: number; timeoutMs: number; signal?: AbortSignal }): Promise<{ rows: unknown[][] }>;
      columns(database: string, table: string): Promise<unknown[]>;
      readers(): { idle: number; busy: number };
      close(): Promise<void>;
    };
    const sqlite = (await import(pathToFileURL(resolve('plugins/sqlite/server/index.js')).href)) as {
      fileOf(address: string): string;
      IDLE_MS: number;
      connectors: { sqlite: { connect(settings: { url: string; timeoutMs: number }): Reader } };
    };
    const dir = process.env['SQLITE_DIR']!;
    expect(() => sqlite.fileOf('sqlite:../shop.db')).toThrow(/inside the SQLite folder/);
    expect(() => sqlite.fileOf('sqlite:nothing.db')).toThrow(/there is no file nothing.db/);
    // A link that leads out of the folder (where the system lets this test make one).
    const outside = tempDir('outside-');
    writeFileSync(join(outside, 'secret.db'), readFileSync(join(dir, 'shop.db')));
    let linked = true;
    try {
      symlinkSync(join(outside, 'secret.db'), join(dir, 'link.db'));
    } catch {
      linked = false;
    }
    if (linked) expect(() => sqlite.fileOf('sqlite:link.db')).toThrow(/inside the SQLite folder/);

    const c = sqlite.connectors.sqlite.connect({ url: 'sqlite:shop.db', timeoutMs: 5_000 });
    const endless = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n';
    try {
      await expect(c.query(endless, [], { maxRows: 10, timeoutMs: 500 })).rejects.toThrow(/took longer than 1 s/);
      expect(c.readers()).toEqual({ idle: 0, busy: 0 });
      const stop = new AbortController();
      const stopped = c.query(endless, [], { maxRows: 10, timeoutMs: 5_000, signal: stop.signal });
      setTimeout(() => stop.abort(), 100);
      await expect(stopped).rejects.toThrow(/cancelled/);
      expect(c.readers()).toEqual({ idle: 0, busy: 0 });
      // The next question gets its answer from a new reader, which then waits for another.
      expect((await c.query('SELECT count(*) AS n FROM sales', [], { maxRows: 10, timeoutMs: 5_000 })).rows).toEqual([[3n]]);
      expect(c.readers()).toEqual({ idle: 1, busy: 0 });
      // No row is read past what the platform keeps.
      const wide = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10000) SELECT i, printf('%0100d', i) AS pad FROM n";
      expect((await c.query(wide, [], { maxRows: 10_000, maxBytes: 5_000, timeoutMs: 5_000 })).rows.length).toBeLessThan(100);
      await expect(c.columns('main', 'nowhere')).rejects.toThrow(/there is no table main.nowhere/);
      // A reader left waiting ends after a while.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await c.query('SELECT 1', [], { maxRows: 1, timeoutMs: 5_000 });
        expect(c.readers().idle).toBe(1);
        vi.advanceTimersByTime(sqlite.IDLE_MS + 1);
        expect(c.readers().idle).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    } finally {
      await c.close();
    }
  });

  it('a SQLite connection moves to another file without a password to type', async () => {
    const dir = process.env['SQLITE_DIR']!;
    writeFileSync(join(dir, 'shop-2027.db'), readFileSync(join(dir, 'shop.db')));
    const login = await app.request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ana@demo.com', password: PASSWORD }),
    });
    const res = await app.request('http://localhost/api/admin/teams/demo/spain/connections/shop', {
      method: 'PATCH',
      headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json', cookie: login.headers.get('set-cookie')!.split(';')[0]! },
      body: JSON.stringify({ url: 'sqlite:shop-2027.db' }),
    });
    expect(res.status).toBe(200);
    expect((await getConnection(world.db, 'demo/spain', 'shop')).settings.url).toBe('sqlite:shop-2027.db');
  });

  it('a plugin’s connector made by the pool takes a place among its connection’s queries, as the built-ins do', async () => {
    const registry = PluginRegistry.load(resolve('plugins'), () => undefined);
    const server = await ServerPlugins.load(registry, ['sqlite'], () => undefined);
    const taken: string[] = [];
    const slots = {
      run: async <T>(id: string, _request: unknown, fn: () => Promise<T>) => {
        taken.push(id);
        return fn();
      },
    } as unknown as QuerySlots;
    const c = server.factories()['sqlite']!({ url: 'sqlite:shop.db', username: '', timeoutMs: 5_000, maxRows: 10, maxConcurrent: 1, databases: ['main'] }, '', { connectionId: 'shop', slots });
    try {
      expect((await c.query('SELECT count(*) AS n FROM sales', { maxRows: 10, timeoutMs: 5_000 })).rows).toEqual([[3]]);
    } finally {
      await c.close();
    }
    expect(taken).toEqual(['shop']);
  });

    it('a page’s data downloads as Excel, and the web app hears what plugins add', async () => {
    const cookie = async () => {
      const res = await app.request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ana@demo.com', password: PASSWORD }),
      });
      return res.headers.get('set-cookie')!.split(';')[0]!;
    };
    const headers = { host: 'localhost', cookie: await cookie() };
    // Ana works in Spain, where the page is.
    await app.request('http://localhost/api/me/team', {
      method: 'POST',
      headers: { ...headers, origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ team: 'demo/spain' }),
    });
    const me = (await (await app.request('http://localhost/api/me', { headers })).json()) as Record<string, unknown>;
    expect(me['data_formats']).toEqual([{ id: 'xlsx', title: 'Excel', extension: 'xlsx', texts: { es: { title: 'Excel' }, pt: { title: 'Excel' }, fr: { title: 'Excel' } } }]);
    expect(me['connection_kinds']).toEqual([
      expect.objectContaining({ kind: 'sqlite', schemes: ['sqlite'], credentials: false, texts: {
          es: { title: 'SQLite', description: expect.stringMatching(/^Un archivo de base de datos SQLite/) },
          pt: { title: 'SQLite', description: expect.stringMatching(/^Um arquivo de banco de dados SQLite/) },
          fr: { title: 'SQLite', description: expect.stringMatching(/^Un fichier de base de données SQLite/) },
        },
      }),
    ]);

    const res = await app.request('http://localhost/api/dashboards/sales/csv/sales?format=xlsx', { headers });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.headers.get('content-disposition')).toMatch(/filename="sales-sales-\d{4}-\d{2}-\d{2}\.xlsx"/);
    const sheet = readFirstSheet(Buffer.from(await res.arrayBuffer()), 100, 10);
    expect(sheet.rows[0]).toEqual(['campaign', 'sales']);
    expect(sheet.rows[1]).toEqual(['campaign_0', '0']);
    const csv = await app.request('http://localhost/api/dashboards/sales/csv/sales', { headers });
    expect(csv.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    const wrong = await app.request('http://localhost/api/dashboards/sales/csv/sales?format=docx', { headers });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ code: 'format.unknown' });
  });

  it('a delivery attaches its data in a plugin’s format', async () => {
    const schedules = new Schedules(world.services, ana, { send: async (m) => void outbox.push(m) });
    const input = { frequency: 'weekly', weekday: 1, hour: 8, filters: {}, recipients: ['ana@demo.com'], attach_csv: true };
    await expect(schedules.create('sales', { ...input, data_format: 'docx' })).rejects.toMatchObject({ code: 'schedule.bad_format' });
    const created = await schedules.create('sales', { ...input, data_format: 'xlsx' });
    expect(created).toMatchObject({ attach_csv: true, data_format: 'xlsx' });
    outbox.length = 0;
    await schedules.test(created.id);
    expect(outbox[0]!.text).toContain('The data is attached as Excel.');
    const [file] = outbox[0]!.attachments!;
    expect(file).toMatchObject({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: expect.stringMatching(/^sales-.*\.xlsx$/) });
    expect(readFirstSheet(file!.content as Buffer, 10, 10).rows[0]).toEqual(['campaign', 'sales']);
    // Back to CSV.
    expect(await schedules.update(created.id, { data_format: 'csv' })).toMatchObject({ data_format: 'csv' });
  });

  it('a plugin without components has nothing to turn on for a team', async () => {
    await expect(setPluginEnabled(world.db, world.services.plugins, { team: 'demo/spain', plugin: 'excel', enabled: true })).rejects.toMatchObject({ code: 'plugin.no_components' });
    expect((await createToken(world.db, { team: 'demo/spain', email: 'ana@demo.com' })).token).toBeTruthy();
  });
});
