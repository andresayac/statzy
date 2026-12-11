import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { removeMember, setMember } from '../src/admin.js';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import { deleteDataset } from '../src/catalog.js';
import { createExtract, deleteExtract, listExtracts, queueExtractRun, runDueExtracts, runExtract, updateExtract, type ExtractServices } from '../src/extracts.js';
import { enqueue } from '../src/jobs.js';
import { importTable, MAX_TABLES_PER_TEAM } from '../src/imports.js';
import { MemoryResults } from '../src/results.js';
import { ConnectorPool } from '../src/connectors/pool.js';
import type { ConnectorFactory } from '../src/connectors/types.js';
import { UserError } from '../src/errors.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, fakeFactory, PASSWORD, type World } from './helpers.js';

/**
 * Scheduled extracts (FUE-13): a dataset's rows saved on a schedule into a
 * table of imported files, as the lead who set it may read them: appended
 * with the time of each run (a history, kept some days) or replacing the
 * table (a copy).
 *
 * Team demo/spain: Ana (lead), Luis (viewer). The fake ClickHouse ("replica")
 * answers every query with campaign_0 … campaign_6.
 */

const ORIGIN = 'http://localhost';
let world: World;
let services: ExtractServices;
let ana: Principal;
let ws: Workspace;

const rowsOf = async (table: string) =>
  (await ws.runQuery({ connection: 'files', sql: `SELECT count(*) AS n, count(DISTINCT extracted_at) AS runs FROM ${table}` })).rows[0] as [number, number];

beforeAll(async () => {
  world = await buildWorld();
  world.services = { ...world.services, results: new MemoryResults() };
  services = { ...world.services, files: world.files };
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  ws = new Workspace(world.services, ana);
  await ws.saveDataset(DATASET);
  await importTable(world.db, world.files, world.services.pool, ana, {
    table: 'budgets',
    fileName: 'budgets.csv',
    header: ['campaign', 'budget'],
    rows: [
      ['campaign_1', '100'],
      ['campaign_2', '50'],
    ],
    commaDecimals: false,
    replace: false,
  });
});

afterAll(async () => {
  await world?.files.closeAll();
  await world?.db.close();
});

describe('an extract that adds its rows', () => {
  let id = '';

  it('saves the dataset’s rows with the time of the run into a new table of imported files', async () => {
    const made = await createExtract(world.db, ana, { dataset: 'sales_by_campaign', table: 'sales_history', mode: 'append', every_minutes: 15, keep_days: 7 });
    id = made.id;
    expect(made).toMatchObject({ dataset: 'sales_by_campaign', table: 'sales_history', mode: 'append', every_minutes: 15, keep_days: 7, created_by: 'Ana', last_status: null });
    const ran = await runExtract(services, id, ana.teamId);
    expect(ran).toMatchObject({ last_status: 'ok', last_rows: 7, last_error: null });
    expect(await rowsOf('sales_history')).toEqual([7, 1]);
    const [listed] = await world.db.query<{ file_name: string; rows: number; columns: { name: string }[] }>("SELECT file_name, rows, columns FROM file_tables WHERE name = 'sales_history'");
    expect(listed).toMatchObject({ file_name: 'sales_by_campaign (extract)', rows: 7 });
    expect(listed!.columns.map((c) => c.name)).toEqual(['campaign', 'sales', 'extracted_at']);
    // It ran fresh, as Ana may read the replica.
    expect(world.calls.at(-1)).toMatchObject({ password: 'secret-spain' });
  });

  it('adds each run, and drops the rows older than it keeps', async () => {
    await runExtract(services, id, ana.teamId);
    expect(await rowsOf('sales_history')).toEqual([14, 2]);
    // The first run, ten days ago.
    await world.files.use(ana.teamId, (conn) => conn.run(`UPDATE sales_history SET extracted_at = extracted_at - INTERVAL 10 DAY WHERE extracted_at = (SELECT min(extracted_at) FROM sales_history)`));
    await runExtract(services, id, ana.teamId);
    expect(await rowsOf('sales_history')).toEqual([14, 2]);
  });

  it('is read like any imported table', async () => {
    await ws.saveDataset({ name: 'sales_over_time', connection: 'files', sql: 'SELECT extracted_at, sum(sales) AS sales FROM sales_history GROUP BY extracted_at ORDER BY extracted_at' });
    expect((await ws.runDataset({ name: 'sales_over_time' })).rows).toHaveLength(2);
  });

  it('keeps its table while a dataset reads it, as an imported file does', async () => {
    const [e] = await world.db.query<{ id: string }>("SELECT id FROM dataset_extracts WHERE table_name = 'sales_history'");
    await expect(deleteExtract(world.db, world.files, ana.teamId, e!.id, true)).rejects.toMatchObject({ code: 'import.in_use' });
    // Nothing went: neither the extract nor its table.
    expect(await world.db.query('SELECT 1 FROM dataset_extracts WHERE id = $1', [e!.id])).toHaveLength(1);
    expect(await rowsOf('sales_history')).toEqual([14, 2]);
  });

  it('is refused, and says so, when the dataset’s columns change', async () => {
    await ws.saveDataset({ name: 'budget_rows', connection: 'files', sql: 'SELECT campaign, budget FROM budgets' });
    const budgets = await createExtract(world.db, ana, { dataset: 'budget_rows', table: 'budget_history', mode: 'append', every_minutes: 60, keep_days: 30 });
    expect((await runExtract(services, budgets.id, ana.teamId)).last_status).toBe('ok');
    await ws.saveDataset({ name: 'budget_rows', connection: 'files', sql: 'SELECT campaign FROM budgets' });
    const failed = await runExtract(services, budgets.id, ana.teamId);
    expect(failed).toMatchObject({ last_status: 'failed', last_error: expect.stringContaining('columns of "budget_rows" changed') });
    // What it had stays.
    expect((await ws.runQuery({ connection: 'files', sql: 'SELECT count(*) FROM budget_history' })).rows[0]).toEqual([2]);
  });
});

describe('an extract that replaces its table', () => {
  it('keeps its table name from the start: no import takes it, before or after its first run', async () => {
    await ws.saveDataset({ name: 'pending_rows', connection: 'files', sql: 'SELECT campaign FROM budgets' });
    const pending = await createExtract(world.db, ana, { dataset: 'pending_rows', table: 'pending_copy', mode: 'replace', every_minutes: 1440 });
    const file = (table: string, replace: boolean) =>
      importTable(world.db, world.files, world.services.pool, ana, { table, fileName: 'x.csv', header: ['a'], rows: [['1']], commaDecimals: false, replace });
    await expect(file('pending_copy', false)).rejects.toMatchObject({ code: 'import.table_of_extract', params: { p1: 'pending_copy', p2: 'pending_rows' } });
    await runExtract(services, pending.id, ana.teamId);
    await expect(file('pending_copy', true)).rejects.toMatchObject({ code: 'import.table_of_extract' });
    // Its dataset is not deleted from under it: the extract goes first.
    await expect(deleteDataset(world.db, ana.teamId, 'pending_rows')).rejects.toMatchObject({ code: 'dataset.has_extracts', params: { p1: 'pending_rows', p2: 'pending_copy' } });
    await deleteExtract(world.db, world.files, ana.teamId, pending.id, true);
    await deleteDataset(world.db, ana.teamId, 'pending_rows');
  });

  it('counts an extract that has not run yet among the team’s tables, for imports too', async () => {
    const [{ n }] = (await world.db.query<{ n: number }>('SELECT count(*)::int AS n FROM file_tables WHERE team_id = $1', [ana.teamId])) as [{ n: number }];
    const fillers = Array.from({ length: MAX_TABLES_PER_TEAM - 1 - n }, (_, i) => `filler_${i}`);
    for (const name of fillers) {
      await world.db.query("INSERT INTO file_tables (team_id, name, file_name, rows, columns, imported_at) VALUES ($1, $2, 'x.csv', 0, '[]', now())", [ana.teamId, name]);
    }
    const last = await createExtract(world.db, ana, { dataset: 'sales_by_campaign', table: 'last_place', mode: 'replace', every_minutes: 1440 });
    await expect(
      importTable(world.db, world.files, world.services.pool, ana, { table: 'one_more', fileName: 'x.csv', header: ['a'], rows: [['1']], commaDecimals: false, replace: false }),
    ).rejects.toMatchObject({ code: 'import.too_many_tables' });
    await deleteExtract(world.db, world.files, ana.teamId, last.id, false);
    await world.db.query('DELETE FROM file_tables WHERE team_id = $1 AND name = ANY($2)', [ana.teamId, fillers]);
  });

  it('keeps only the last run: a copy of the dataset', async () => {
    const copy = await createExtract(world.db, ana, { dataset: 'sales_by_campaign', table: 'sales_copy', mode: 'replace', every_minutes: 1440 });
    expect(copy.keep_days).toBeNull();
    await runExtract(services, copy.id, ana.teamId);
    await runExtract(services, copy.id, ana.teamId);
    expect(await rowsOf('sales_copy')).toEqual([7, 1]);
  });
});

describe('running on schedule', () => {
  it('runs the extracts whose time came, once each, and not paused ones', async () => {
    const extracts = await listExtracts(world.db, ana.teamId);
    const history = extracts.find((e) => e.table === 'sales_history')!;
    const copy = extracts.find((e) => e.table === 'sales_copy')!;
    await world.db.query("UPDATE dataset_extracts SET next_run_at = now() - interval '1 minute', paused = false WHERE team_id = $1", [ana.teamId]);
    await updateExtract(world.db, ana.teamId, copy.id, { paused: true });
    const before = (await rowsOf('sales_history'))[1];
    const ran = await runDueExtracts(services);
    expect(ran).toBe(2);
    expect((await rowsOf('sales_history'))[1]).toBe(before + 1);
    // Claimed: its next run is in 15 minutes, so a second look runs nothing.
    expect(await runDueExtracts(services)).toBe(0);
    const after = (await listExtracts(world.db, ana.teamId)).find((e) => e.id === history.id)!;
    expect(new Date(after.next_run_at!).getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
  });

  it('stops a run that outlasts its limit instead of leaving it to write behind the next one', async () => {
    let asked = 0;
    // A database that never answers, but stops when the query is cancelled.
    const hanging: ConnectorFactory = (settings, password) => ({
      ...fakeFactory([])(settings, password),
      query: (_sql, options) =>
        new Promise((_, reject) => {
          asked += 1;
          options.signal?.addEventListener('abort', () => reject(new UserError('The query was cancelled.')), { once: true });
        }),
    });
    const slow = { ...services, pool: new ConnectorPool({ clickhouse: hanging }, world.services.pool.box), results: new MemoryResults() };
    const made = await createExtract(world.db, ana, { dataset: 'sales_by_campaign', table: 'sales_slow', mode: 'replace', every_minutes: 60 });
    await world.db.query("UPDATE dataset_extracts SET paused = true WHERE team_id = $1 AND id <> $2", [ana.teamId, made.id]);
    await world.db.query("UPDATE dataset_extracts SET next_run_at = now() - interval '1 minute', paused = false WHERE id = $1", [made.id]);
    const started = Date.now();
    expect(await runDueExtracts(slow, new Date(), 300)).toBe(1);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(asked).toBe(1);
    const view = (await listExtracts(world.db, ana.teamId)).find((e) => e.id === made.id)!;
    expect(view.last_status).toBe('failed');
    expect(view.last_error).toMatch(/took longer than 15 minutes/);
    // Nothing was written.
    expect((await world.db.query("SELECT 1 FROM file_tables WHERE team_id = $1 AND name = 'sales_slow'", [ana.teamId])).length).toBe(0);
  });

  it('pauses one whose author left the team', async () => {
    await setMember(world.db, { team: 'demo/spain', email: 'luis@demo.com', role: 'lead' });
    const luis = (await authenticate(world.db, world.tokens.luisSpain))!;
    const his = await createExtract(world.db, luis, { dataset: 'sales_by_campaign', table: 'luis_copy', mode: 'replace', every_minutes: 60 });
    await removeMember(world.db, { team: 'demo/spain', email: 'luis@demo.com' });
    const ran = await runExtract(services, his.id, ana.teamId);
    expect(ran).toMatchObject({ last_status: 'failed', paused: true, last_error: expect.stringContaining('no longer in the team') });
  });
});

describe('setting one up', () => {
  it('checks the dataset, the table, how often and how long', async () => {
    const make = (over: Record<string, unknown>) => createExtract(world.db, ana, { dataset: 'sales_by_campaign', table: 'x_table', mode: 'append', every_minutes: 15, keep_days: 7, ...over });
    await expect(make({ dataset: 'nope' })).rejects.toMatchObject({ code: 'dataset.not_found' });
    await expect(make({ table: 'Bad Name' })).rejects.toMatchObject({ code: 'import.table_name' });
    await expect(make({ table: 'budgets' })).rejects.toMatchObject({ code: 'import.table_exists' });
    await expect(make({ mode: 'sometimes' })).rejects.toMatchObject({ code: 'extract.bad_mode' });
    await expect(make({ every_minutes: 5 })).rejects.toMatchObject({ code: 'extract.bad_every' });
    await expect(make({ keep_days: 3650 })).rejects.toMatchObject({ code: 'extract.bad_keep' });
  });

  it('is for team leads, in Administration, and recorded', async () => {
    const app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
    const session = async (email: string) => {
      const res = await app.request(`${ORIGIN}/api/auth/login`, { method: 'POST', headers: { host: 'localhost', origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
      return res.headers.get('set-cookie')!.split(';')[0]!;
    };
    const call = (cookie: string, method: string, path: string, body?: unknown) =>
      app.request(`${ORIGIN}${path}`, {
        method,
        headers: { host: 'localhost', cookie, ...(method !== 'GET' ? { origin: ORIGIN } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    await setMember(world.db, { team: 'demo/spain', email: 'luis@demo.com', role: 'viewer' });
    const luis = await session('luis@demo.com');
    expect((await call(luis, 'GET', '/api/admin/teams/demo/spain/extracts')).status).toBe(404);
    const anaCookie = await session('ana@demo.com');
    const made = await call(anaCookie, 'POST', '/api/admin/teams/demo/spain/extracts', { dataset: 'sales_by_campaign', table: 'sales_daily', mode: 'append', every_minutes: 1440, keep_days: 365 });
    const extract = ((await made.json()) as { extract: { id: string } }).extract;
    // Run now answers at once: the run goes on in the background, and the list shows it until it ends.
    const ran = (await (await call(anaCookie, 'POST', `/api/admin/teams/demo/spain/extracts/${extract.id}/run`)).json()) as { extract: { run_state: string | null } };
    expect(['queued', 'running']).toContain(ran.extract.run_state);
    await vi.waitFor(
      async () => expect((await listExtracts(world.db, ana.teamId)).find((x) => x.id === extract.id)).toMatchObject({ run_state: null, last_status: 'ok' }),
      { timeout: 10_000, interval: 50 },
    );
    expect((await call(anaCookie, 'DELETE', `/api/admin/teams/demo/spain/extracts/${extract.id}?table=drop`)).status).toBe(200);
    expect((await world.db.query("SELECT 1 FROM file_tables WHERE name = 'sales_daily'")).length).toBe(0);
    const actions = (await world.db.query<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'extract.%' ORDER BY id")).map((r) => r.action);
    expect(actions).toEqual(['extract.create', 'extract.run', 'extract.delete']);
  });
});

describe('running one now', () => {
  it('runs in the background, once however often it is asked, and starts its schedule again', async () => {
    const e = await createExtract(world.db, ana, { dataset: 'sales_by_campaign', table: 'sales_now', mode: 'append', every_minutes: 60, keep_days: 7 });
    const jobs = async () => (await world.db.query("SELECT 1 FROM jobs WHERE kind = 'extract' AND subject_id = $1", [e.id])).length;
    // A run already waits (its time an hour away, so no place takes it here): asking again adds none.
    await enqueue(world.db, { kind: 'extract', subjectId: e.id, teamId: ana.teamId, runAfter: new Date(Date.now() + 3_600_000) });
    expect((await queueExtractRun(services, e.id, ana.teamId)).run_state).toBe('queued');
    expect(await jobs()).toBe(1);
    await world.db.query("DELETE FROM jobs WHERE subject_id = $1", [e.id]);

    const asked = await queueExtractRun(services, e.id, ana.teamId);
    expect(['queued', 'running']).toContain(asked.run_state);
    expect(new Date(asked.next_run_at!).getTime()).toBeGreaterThan(Date.now() + 59 * 60_000);
    await vi.waitFor(
      async () => expect((await listExtracts(world.db, ana.teamId)).find((x) => x.id === e.id)).toMatchObject({ run_state: null, last_status: 'ok', last_rows: 7 }),
      { timeout: 10_000, interval: 50 },
    );
    expect(await rowsOf('sales_now')).toEqual([7, 1]);
    await expect(queueExtractRun(services, '00000000-0000-0000-0000-000000000000', ana.teamId)).rejects.toMatchObject({ code: 'extract.not_found' });
  });
});
