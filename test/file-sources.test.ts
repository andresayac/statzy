import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import type { FileServices } from '../src/file-sources.js';

/** The addresses the tests serve: caught here instead of the network (real ones are https and public). */
const served = new Map<string, () => Response | Promise<Response>>();
const asked: { url: string; headers: Headers }[] = [];
vi.mock('../src/outbound.js', async (original) => ({
  ...(await original<typeof import('../src/outbound.js')>()),
  outboundFetch: vi.fn(async (url: string | URL, init: RequestInit = {}) => {
    asked.push({ url: String(url), headers: new Headers(init.headers) });
    const answer = served.get(String(url));
    if (!answer) throw new TypeError('fetch failed');
    return answer();
  }),
}));

const { createApp } = await import('../src/app.js');
const { authenticate } = await import('../src/auth.js');
const { reservedError } = await import('../src/outbound.js');
const { claimDueRefreshes, fetchSource, fileRefreshJob, importFromAddress, sourceAddress } = await import('../src/file-sources.js');
const { runDueJobs } = await import('../src/jobs.js');
const { Workspace } = await import('../src/workspace.js');
const { buildWorld, PASSWORD } = await import('./helpers.js');
const { TestClient } = await import('./support/http.js');

/**
 * Tables imported from an address: a spreadsheet published as CSV becomes a
 * table, read again on a schedule. Ana leads demo/spain, Luis is a viewer
 * there.
 */

let world: Awaited<ReturnType<typeof buildWorld>>;
let app: Hono;
let services: FileServices;
const ana = new TestClient(() => app);
const luis = new TestClient(() => app);

const SHEET = 'https://sheets.example.com/d/abc/pub?output=csv&key=s3cret';
const csv = (body: string, headers: Record<string, string> = {}) => () =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="Targets - Sheet1.csv"', ...headers } });
const TARGETS = 'Store,Month,Target\nNorth,2026-11,1200\nSouth,2026-11,900\n';
/** The sheet a week later: a store and a column more. */
const MORE = 'Store,Month,Target,Owner\nNorth,2026-11,1200,x\nSouth,2026-11,900,x\nCenter,2026-11,700,x\n';
/** And later still: the store gone again. */
const LESS = 'Store,Month,Target,Owner\nNorth,2026-11,1200,y\nSouth,2026-11,900,y\n';

beforeAll(async () => {
  world = await buildWorld();
  services = { ...world.services, files: world.files };
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await ana.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
  await ana.req('POST', '/api/me/team', { team: 'demo/spain' });
  await luis.req('POST', '/api/auth/login', { email: 'luis@demo.com', password: PASSWORD });
  await luis.req('POST', '/api/me/team', { team: 'demo/spain' });
});

beforeEach(() => {
  asked.length = 0;
});

afterAll(async () => {
  await world?.files.closeAll();
  await world?.db.close();
});

const sum = async (table: string) => {
  const who = (await authenticate(world.db, world.tokens.anaSpain))!;
  return (await new Workspace(world.services, who).runQuery({ connection: 'files', sql: `SELECT count(*), sum(target) FROM ${table}` })).rows[0];
};
const sourceRow = async (table: string) =>
  (await world.db.query<Record<string, unknown>>('SELECT * FROM file_tables WHERE name = $1', [table]))[0]!;

describe('the address of a file', () => {
  it('is https, without a user name or password, and loses its fragment', () => {
    expect(sourceAddress(' https://example.com/a.csv#top ').href).toBe('https://example.com/a.csv');
    for (const bad of ['http://example.com/a.csv', 'ftp://example.com/a.csv', 'https://ana:pw@example.com/a.csv', 'not an address', '', 42, `https://example.com/${'x'.repeat(2_100)}`]) {
      expect(() => sourceAddress(bad)).toThrow(expect.objectContaining({ code: 'file_source.bad_url' }));
    }
  });

  it('gives the file and its name, from the answer or the address', async () => {
    served.set('https://files.example.com/exports/stock.csv', csv('a\n1\n', { 'content-disposition': "attachment; filename*=UTF-8''Stock%20d%C3%ADa.csv" }));
    served.set('https://files.example.com/exports/plain.csv', () => new Response('a\n1\n'));
    expect((await fetchSource(new URL('https://files.example.com/exports/stock.csv'))).fileName).toBe('Stock día.csv');
    const plain = await fetchSource(new URL('https://files.example.com/exports/plain.csv'));
    expect(plain.fileName).toBe('plain.csv');
    expect(new TextDecoder().decode(plain.bytes)).toBe('a\n1\n');
    expect(asked[0]!.headers.get('accept')).toContain('text/csv');
  });

  it('says what the address answered when it is not a file', async () => {
    const at = (path: string, answer: () => Response) => {
      served.set(`https://files.example.com/${path}`, answer);
      return fetchSource(new URL(`https://files.example.com/${path}`));
    };
    await expect(at('private', () => new Response('no', { status: 403 }))).rejects.toMatchObject({ code: 'file_source.denied', params: { p1: 'files.example.com', p2: 403 } });
    await expect(at('gone', () => new Response('no', { status: 404 }))).rejects.toMatchObject({ code: 'file_source.status', params: { p2: 404 } });
    await expect(at('page', () => new Response('<html><body>Sign in</body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } }))).rejects.toMatchObject({
      code: 'file_source.web_page',
    });
    // A sign-in page without its type is a page too.
    await expect(at('untyped', () => new Response('\n<!DOCTYPE html><html></html>'))).rejects.toMatchObject({ code: 'file_source.web_page' });
    await expect(at('large', () => new Response('a', { headers: { 'content-length': String(26 * 1024 * 1024) } }))).rejects.toMatchObject({ code: 'file.too_large' });
    // Too large without saying so: it stops past 25 MB.
    const chunk = new Uint8Array(1024 * 1024).fill(97);
    let sent = 0;
    const endless = () =>
      new Response(
        new ReadableStream({
          pull(c) {
            sent += 1;
            c.enqueue(chunk);
          },
        }),
      );
    await expect(at('endless', endless)).rejects.toMatchObject({ code: 'file.too_large' });
    expect(sent).toBeLessThan(30);
    await expect(fetchSource(new URL('https://nowhere.example.com/a.csv'))).rejects.toMatchObject({ code: 'file_source.unreachable', params: { p1: 'nowhere.example.com' } });
    // The outbound checks' own refusal (a metadata service) comes back as it is.
    served.set('https://files.example.com/reserved', () => {
      throw reservedError();
    });
    await expect(fetchSource(new URL('https://files.example.com/reserved'))).rejects.toMatchObject({ code: 'outbound.reserved' });
  });
});

describe('importing from an address', () => {
  it('imports the file as a table read again on a schedule, and never shows the address', async () => {
    served.set(SHEET, csv(TARGETS));
    const r = await ana.req('POST', '/api/files/url', { url: SHEET, table: 'targets', replace: false, every_minutes: 60 });
    expect(r.json).toMatchObject({
      name: 'targets',
      rows: 2,
      file_name: 'Targets - Sheet1.csv',
      columns: [{ name: 'store' }, { name: 'month' }, { name: 'target', type: 'BIGINT' }],
      source: { host: 'sheets.example.com', every_minutes: 60, paused: false, status: 'ok' },
    });
    expect(await sum('targets')).toEqual([2, 2100]);
    const row = await sourceRow('targets');
    // Sealed: the address can hold a key.
    expect(String(row['source_url'])).toMatch(/^v1:/);
    expect(new Date(String(row['next_refresh_at'])).getTime() - Date.now()).toBeGreaterThan(59 * 60_000);

    const list = await ana.req('GET', '/api/files');
    expect(list.json.tables.find((t: { name: string }) => t.name === 'targets')).toMatchObject({ source: { host: 'sheets.example.com', set_by: 'Ana' } });
    expect(list.text).not.toContain('s3cret');
    expect((await luis.req('GET', '/api/files')).json.tables.find((t: { name: string }) => t.name === 'targets').source.host).toBe('sheets.example.com');
    const log = await world.db.query<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE action = 'file.import' AND target = 'targets'");
    expect(log[0]!.details).toMatchObject({ host: 'sheets.example.com', every_minutes: 60 });
    expect(JSON.stringify(log)).not.toContain('s3cret');
  });

  it('saves nothing when the address fails, and refuses viewers, other schedules and taken names', async () => {
    served.set('https://files.example.com/missing.csv', () => new Response('', { status: 404 }));
    expect(await ana.req('POST', '/api/files/url', { url: 'https://files.example.com/missing.csv', table: 'missing', every_minutes: 60 })).toMatchObject({
      status: 400,
      json: { code: 'file_source.status' },
    });
    expect((await world.db.query("SELECT 1 FROM file_tables WHERE name = 'missing'")).length).toBe(0);
    expect(await luis.req('POST', '/api/files/url', { url: SHEET, table: 'mine', every_minutes: 60 })).toMatchObject({ status: 403, json: { code: 'import.viewer' } });
    expect(await ana.req('POST', '/api/files/url', { url: SHEET, table: 'other', every_minutes: 5 })).toMatchObject({ status: 400, json: { code: 'file_source.bad_every' } });
    expect(await ana.req('POST', '/api/files/url', { url: 'http://sheets.example.com/a.csv', table: 'other', every_minutes: 60 })).toMatchObject({
      status: 400,
      json: { code: 'file_source.bad_url' },
    });
    expect(await ana.req('POST', '/api/files/url', { url: SHEET, table: 'targets', every_minutes: 60 })).toMatchObject({ status: 400, json: { code: 'import.table_exists' } });
  });

  it('reads it again now, taking new rows and columns, and keeps the table when a column is gone', async () => {
    served.set(SHEET, csv(MORE));
    const r = await ana.req('POST', '/api/files/targets/refresh');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ imported: { rows: 3 }, source: { status: 'ok' } });
    expect(await sum('targets')).toEqual([3, 2800]);

    served.set(SHEET, csv('Store,Goal\nNorth,1\n'));
    const gone = await ana.req('POST', '/api/files/targets/refresh');
    expect(gone).toMatchObject({ status: 400, json: { code: 'file_source.columns_gone' } });
    expect(gone.json.error).toContain('month, target');
    expect(await sum('targets')).toEqual([3, 2800]);
    const listed = (await ana.req('GET', '/api/files')).json.tables.find((t: { name: string }) => t.name === 'targets');
    expect(listed.source).toMatchObject({ status: 'failed', error_code: 'file_source.columns_gone', error_params: { p1: 'month, target, owner' } });
    expect(await luis.req('POST', '/api/files/targets/refresh')).toMatchObject({ status: 403 });
    expect(await ana.req('POST', '/api/files/nothing/refresh')).toMatchObject({ status: 404, json: { code: 'file_source.none' } });
    const actions = await world.db.query<{ action: string }>("SELECT action FROM audit_log WHERE target = 'targets' ORDER BY id");
    expect(actions.map((a) => a.action)).toEqual(['file.import', 'file.refresh', 'file.refresh']);
  });

  it('reads it again on its schedule, and tells the person who set it of the first failure only', async () => {
    served.set(SHEET, csv(LESS));
    await world.db.query("UPDATE file_tables SET next_refresh_at = now() - interval '1 minute' WHERE name = 'targets'");
    expect(await claimDueRefreshes(world.db)).toBe(1);
    // Claimed: a second process finds it is not due any more.
    expect(await claimDueRefreshes(world.db)).toBe(0);
    expect(await runDueJobs(world.db, services, [fileRefreshJob])).toBe(1);
    expect(await sum('targets')).toEqual([2, 2100]);
    expect((await sourceRow('targets'))['refresh_status']).toBe('ok');

    served.set(SHEET, () => new Response('', { status: 500 }));
    const failNow = async () => {
      await world.db.query("UPDATE file_tables SET next_refresh_at = now() - interval '1 minute' WHERE name = 'targets'");
      await claimDueRefreshes(world.db);
      await runDueJobs(world.db, services, [fileRefreshJob]);
    };
    await failNow();
    await failNow();
    expect((await sourceRow('targets'))['refresh_error_code']).toBe('file_source.status');
    const told = await world.db.query<{ subject: Record<string, string> }>("SELECT subject FROM notifications WHERE kind = 'file.refresh_failed'");
    expect(told).toEqual([{ subject: { href: '/files', table: 'targets', host: 'sheets.example.com' } }]);
    const jobs = await world.db.query<{ state: string }>("SELECT state FROM jobs WHERE kind = 'file_refresh' ORDER BY created_at");
    expect(jobs.map((j) => j.state)).toEqual(['done', 'failed', 'failed']);
    // The table stays as the last good read left it.
    expect(await sum('targets')).toEqual([2, 2100]);
  });

  it('pauses when the person who set it can no longer import files', async () => {
    const luisId = (await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'luis@demo.com'"))[0]!.id;
    await world.db.query("UPDATE file_tables SET source_by = $1, next_refresh_at = now() - interval '1 minute' WHERE name = 'targets'", [luisId]);
    await claimDueRefreshes(world.db);
    await runDueJobs(world.db, services, [fileRefreshJob]);
    const row = await sourceRow('targets');
    expect(row).toMatchObject({ next_refresh_at: null, refresh_status: 'failed', refresh_error_code: 'file_source.person_gone' });
    expect((await ana.req('GET', '/api/files')).json.tables.find((t: { name: string }) => t.name === 'targets').source.paused).toBe(true);
  });

  it('changes how often, pauses and resumes, and stops reading from the address', async () => {
    expect((await ana.req('PUT', '/api/files/targets/source', { every_minutes: 1440, paused: false })).json).toMatchObject({ every_minutes: 1440, paused: false });
    // Taken back from a pause, it is read at the next check.
    expect(new Date(String((await sourceRow('targets'))['next_refresh_at'])).getTime()).toBeLessThanOrEqual(Date.now());
    expect((await ana.req('PUT', '/api/files/targets/source', { paused: true })).json).toMatchObject({ paused: true, next_refresh_at: null });
    expect(await ana.req('PUT', '/api/files/targets/source', { every_minutes: 7 })).toMatchObject({ status: 400, json: { code: 'file_source.bad_every' } });
    expect(await luis.req('PUT', '/api/files/targets/source', { paused: false })).toMatchObject({ status: 403 });
    expect((await ana.req('DELETE', '/api/files/targets/source')).status).toBe(200);
    expect((await ana.req('GET', '/api/files')).json.tables.find((t: { name: string }) => t.name === 'targets').source).toBeNull();
    expect(await sum('targets')).toEqual([2, 2100]);
    expect(await ana.req('DELETE', '/api/files/targets/source')).toMatchObject({ status: 404 });
  });

  it('stops reading from the address when a file replaces the table', async () => {
    const who = (await authenticate(world.db, world.tokens.anaSpain))!;
    served.set('https://files.example.com/stock.csv', csv('Product,Units\nLamp,3\n'));
    await importFromAddress(services, who, { url: 'https://files.example.com/stock.csv', table: 'stock', replace: false, every_minutes: 360 });
    expect((await sourceRow('stock'))['source_host']).toBe('files.example.com');
    const res = await app.request('http://localhost/api/files?name=stock.csv&table=stock&replace=1', {
      method: 'POST',
      headers: { host: 'localhost', origin: 'http://localhost', cookie: ana.cookie, 'content-type': 'application/octet-stream' },
      body: 'Product,Units\nDesk,5\n',
    });
    expect(res.status).toBe(200);
    expect(await sourceRow('stock')).toMatchObject({ source_url: null, source_host: null, next_refresh_at: null, refresh_status: null });
  });
});
