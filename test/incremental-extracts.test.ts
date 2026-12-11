import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authenticate, type Principal } from '../src/auth.js';
import { createExtract, listExtracts, runExtract, updateExtract, type ExtractServices } from '../src/extracts.js';
import { importTable } from '../src/imports.js';
import { MemoryResults } from '../src/results.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, type World } from './helpers.js';

/**
 * Incremental extracts (DATA-8): each run reads the rows of a dataset from its
 * watermark on, through a parameter, and writes the new ones (or, with keys,
 * replaces the ones read again). The dataset reads an imported table of
 * events, which the tests replace to make rows arrive.
 */

let world: World;
let services: ExtractServices;
let ana: Principal;
let ws: Workspace;

const events = async (rows: [number, string, string][]) =>
  importTable(world.db, world.files, world.services.pool, ana, {
    table: 'events',
    fileName: 'events.csv',
    header: ['id', 'name', 'updated_at'],
    rows: rows.map(([id, name, at]) => [String(id), name, at]),
    commaDecimals: false,
    replace: true,
  });
const read = async (table: string) =>
  (await ws.runQuery({ connection: 'files', sql: `SELECT id, name, CAST(updated_at AS VARCHAR) FROM ${table} ORDER BY id` })).rows.map((r) => r.join(' '));
const extract = async (id: string) => (await listExtracts(world.db, ana.teamId)).find((e) => e.id === id)!;

beforeAll(async () => {
  world = await buildWorld();
  world.services = { ...world.services, results: new MemoryResults() };
  services = { ...world.services, files: world.files };
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  ws = new Workspace(world.services, ana);
  await events([
    [1, 'signup', '2026-12-01 10:00:00'],
    [2, 'order', '2026-12-02 10:00:00'],
    [3, 'refund', '2026-12-03 10:00:00'],
  ]);
  await ws.saveDataset({
    name: 'events_since',
    connection: 'files',
    sql: 'SELECT id, name, updated_at FROM events WHERE updated_at >= {since:DateTime} ORDER BY updated_at',
    parameters: [{ name: 'since', type: 'datetime', default: '2000-01-01 00:00:00' }],
  });
});

afterAll(async () => {
  await world?.files.closeAll();
  await world?.db.close();
});

describe('an incremental extract', () => {
  let plain = '';
  let keyed = '';

  it('starts where it is told, and its watermark is the highest value written', async () => {
    const made = await createExtract(world.db, ana, {
      dataset: 'events_since',
      table: 'events_copy',
      mode: 'incremental',
      every_minutes: 60,
      incremental: { column: 'updated_at', param: 'since', start_from: '2026-12-02' },
    });
    plain = made.id;
    expect(made).toMatchObject({ mode: 'incremental', keep_days: null, incremental: { column: 'updated_at', param: 'since', type: 'datetime', keys: [], start_from: '2026-12-02 00:00:00', watermark: null } });
    const ran = await runExtract(services, plain, ana.teamId);
    expect(ran).toMatchObject({ last_status: 'ok', last_rows: 2, incremental: { watermark: '2026-12-03 10:00:00', behind: false } });
    expect(await read('events_copy')).toEqual(['2 order 2026-12-02 10:00:00', '3 refund 2026-12-03 10:00:00']);
  });

  it('adds only the rows after its watermark, and nothing when nothing came', async () => {
    await events([
      [1, 'signup', '2026-12-01 10:00:00'],
      [2, 'order', '2026-12-02 10:00:00'],
      [3, 'refund', '2026-12-03 10:00:00'],
      [4, 'order', '2026-12-04 09:30:00'],
    ]);
    expect(await runExtract(services, plain, ana.teamId)).toMatchObject({ last_status: 'ok', last_rows: 1, incremental: { watermark: '2026-12-04 09:30:00' } });
    expect(await runExtract(services, plain, ana.teamId)).toMatchObject({ last_status: 'ok', last_rows: 0 });
    expect(await read('events_copy')).toHaveLength(3);
    // Each run's time is kept with the rows it wrote.
    const stamps = await ws.runQuery({ connection: 'files', sql: 'SELECT count(DISTINCT extracted_at) FROM events_copy' });
    expect(stamps.rows).toEqual([[2]]);
  });

  it('with keys and an overlap, reads late rows again and replaces their copy', async () => {
    const made = await createExtract(world.db, ana, {
      dataset: 'events_since',
      table: 'events_latest',
      mode: 'incremental',
      every_minutes: 60,
      incremental: { column: 'updated_at', param: 'since', start_from: '2026-12-01 00:00:00', keys: ['id'], overlap_minutes: 1440 },
    });
    keyed = made.id;
    expect(await runExtract(services, keyed, ana.teamId)).toMatchObject({ last_rows: 4 });
    // Row 3 changes (a refund turned into a return) and a late row 5 comes with a time before the watermark.
    await events([
      [1, 'signup', '2026-12-01 10:00:00'],
      [2, 'order', '2026-12-02 10:00:00'],
      [3, 'return', '2026-12-04 08:00:00'],
      [4, 'order', '2026-12-04 09:30:00'],
      [5, 'late', '2026-12-03 23:00:00'],
    ]);
    expect(await runExtract(services, keyed, ana.teamId)).toMatchObject({ last_status: 'ok', incremental: { watermark: '2026-12-04 09:30:00' } });
    expect(await read('events_latest')).toEqual([
      '1 signup 2026-12-01 10:00:00',
      '2 order 2026-12-02 10:00:00',
      '3 return 2026-12-04 08:00:00',
      '4 order 2026-12-04 09:30:00',
      '5 late 2026-12-03 23:00:00',
    ]);
  });

  it('reads again from a value: those rows leave the table and come back', async () => {
    const v = await updateExtract(world.db, ana.teamId, plain, { read_from: '2026-12-03 00:00:00' }, world.files);
    expect(v.incremental).toMatchObject({ start_from: '2026-12-03 00:00:00', watermark: null });
    expect(await read('events_copy')).toEqual(['2 order 2026-12-02 10:00:00']);
    const row = await world.db.query<{ n: number }>("SELECT rows AS n FROM file_tables WHERE name = 'events_copy'");
    expect(row[0]!.n).toBe(1);
    expect(new Date(v.next_run_at!).getTime()).toBeLessThanOrEqual(Date.now());
    await runExtract(services, plain, ana.teamId);
    expect(await read('events_copy')).toEqual([
      '2 order 2026-12-02 10:00:00',
      '3 return 2026-12-04 08:00:00',
      '4 order 2026-12-04 09:30:00',
      '5 late 2026-12-03 23:00:00',
    ]);
    await expect(updateExtract(world.db, ana.teamId, plain, { read_from: 'last week' }, world.files)).rejects.toMatchObject({ code: 'extract.start_from' });
  });

  it('catches up a backlog run by run, writing the rows before the last value it read', async () => {
    const made = await createExtract(world.db, ana, {
      dataset: 'events_since',
      table: 'events_backlog',
      mode: 'incremental',
      every_minutes: 1440,
      incremental: { column: 'updated_at', param: 'since', start_from: '2026-11-01' },
    });
    // A run cut at its limit: the first three rows, in order.
    const real = Workspace.prototype.datasetRows;
    const spy = vi.spyOn(Workspace.prototype, 'datasetRows').mockImplementationOnce(async function (this: Workspace, ...args) {
      const r = await real.apply(this, args);
      return { ...r, rows: r.rows.slice(0, 3), truncated: true };
    });
    const first = await runExtract(services, made.id, ana.teamId);
    spy.mockRestore();
    expect(first).toMatchObject({ last_rows: 2, incremental: { watermark: '2026-12-02 10:00:00', behind: true } });
    expect(new Date(first.next_run_at!).getTime()).toBeLessThanOrEqual(Date.now());
    const second = await runExtract(services, made.id, ana.teamId);
    expect(second).toMatchObject({ last_rows: 3, incremental: { watermark: '2026-12-04 09:30:00', behind: false } });
    expect(await read('events_backlog')).toHaveLength(5);
  });

  it('is refused when its parameter, its overlap or its start do not fit, and fails when its column is gone', async () => {
    const make = (incremental: Record<string, unknown>) =>
      createExtract(world.db, ana, { dataset: 'events_since', table: 'events_x', mode: 'incremental', every_minutes: 60, incremental: { column: 'updated_at', param: 'since', start_from: '2026-12-01', ...incremental } });
    await expect(make({ param: 'until' })).rejects.toMatchObject({ code: 'extract.watermark_param', params: { p1: 'since' } });
    await expect(make({ overlap_minutes: 60 })).rejects.toMatchObject({ code: 'extract.overlap_needs_key' });
    await expect(make({ overlap_minutes: 7, keys: ['id'] })).rejects.toMatchObject({ code: 'extract.bad_overlap' });
    await expect(make({ start_from: 'soon' })).rejects.toMatchObject({ code: 'extract.start_from' });
    await expect(make({ column: '' })).rejects.toMatchObject({ code: 'extract.watermark_column' });
    const gone = await make({ column: 'changed_at' });
    const ran = await runExtract(services, gone.id, ana.teamId);
    expect(ran).toMatchObject({ last_status: 'failed' });
    expect(ran.last_error).toContain('no column changed_at');
    await expect(updateExtract(world.db, ana.teamId, gone.id, { read_from: '2026-12-01' })).resolves.toBeTruthy();
    const other = await createExtract(world.db, ana, { dataset: 'events_since', table: 'events_y', mode: 'append', every_minutes: 60, keep_days: 7 });
    await expect(updateExtract(world.db, ana.teamId, other.id, { read_from: '2026-12-01' })).rejects.toMatchObject({ code: 'extract.not_incremental' });
    expect((await extract(other.id)).incremental).toBeNull();
  });
});
