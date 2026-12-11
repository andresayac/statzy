import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { addAreaMember, createArea, getConnection, removeAreaMember } from '../src/admin.js';
import { createApp } from '../src/app.js';
import { listAudit } from '../src/audit.js';
import { authenticate, type Principal } from '../src/auth.js';
import { clearAreaAccess, setAreaAccess } from '../src/connection-access.js';
import { Dashboards } from '../src/dashboards/service.js';
import { editDashboardData } from '../src/data-edits.js';
import { importTable, readTable } from '../src/imports.js';
import { MemoryResults } from '../src/results.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';

/**
 * Changing data from a dashboard: a table of the team's imported files (each
 * person's schedule) that the page declares in "edits" and a pt-table names
 * with edit="schedules". Ana leads demo/spain, Luis is a viewer there.
 */

let world: World;
let ana: Principal;
let luis: Principal;
let app: Hono;

const doc = (edits: Record<string, unknown> = { schedules: { table: 'schedules', key: ['ext'], columns: ['starts', 'ends', 'hours'] } }) => ({
  title: 'Schedules',
  data: { s: { dataset: 'schedule_list' } },
  edits,
  html: '<section data-block="Schedules"><pt-table data="s" edit="schedules"></pt-table></section>',
});

const read = async () => {
  const r = await new Workspace(world.services, ana).runDataset({ name: 'schedule_list' });
  return r.rows.map((row) => row.map(String).join(' '));
};

beforeAll(async () => {
  world = await buildWorld();
  world.services = { ...world.services, results: new MemoryResults() };
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  luis = (await authenticate(world.db, world.tokens.luisSpain))!;
  await importTable(world.db, world.files, world.services.pool, ana, {
    table: 'schedules',
    fileName: 'schedules.csv',
    header: ['ext', 'starts', 'ends', 'hours'],
    rows: [
      ['1001', '09:00', '17:00', '8'],
      ['1002', '10:00', '14:00', '4.5'],
    ],
    commaDecimals: false,
    replace: false,
  });
  await new Workspace(world.services, ana).saveDataset({
    name: 'schedule_list',
    description: 'Each person and their schedule.',
    connection: 'files',
    sql: 'SELECT ext, starts, ends, hours FROM schedules ORDER BY ext',
  });
  const boards = new Dashboards(world.services, ana);
  await boards.save({ name: 'schedules', doc: doc(), source: 'mcp' });
  await boards.publish('schedules', 'team', 1);
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
});

afterAll(async () => {
  await world?.files.closeAll();
  await world?.db.close();
});

describe('changing data from a dashboard', () => {
  it('changes a row by its key, and what the page reads changes at once', async () => {
    expect(await read()).toEqual(['1001 09:00 17:00 8', '1002 10:00 14:00 4.5']);
    const r = await editDashboardData(world.services, ana, { dashboard: 'schedules', edit: 'schedules', key: { ext: 1001 }, values: { starts: '08:30', hours: 8.5 } });
    expect(r).toEqual({ table: 'schedules', inserted: false, rows: 2 });
    // The team's files changed: the kept result is not served again.
    expect(await read()).toEqual(['1001 08:30 17:00 8.5', '1002 10:00 14:00 4.5']);
  });

  it('adds the row of someone who has none yet, and an emptied cell is empty', async () => {
    const r = await editDashboardData(world.services, ana, { dashboard: 'schedules', version: 'draft', edit: 'schedules', key: { ext: '1003' }, values: { starts: '07:00', ends: '' } });
    expect(r).toEqual({ table: 'schedules', inserted: true, rows: 3 });
    expect(await read()).toContain('1003 07:00 null null');
    const listed = await world.db.query<{ rows: number }>('SELECT rows FROM file_tables WHERE team_id = $1 AND name = $2', [ana.teamId, 'schedules']);
    expect(listed[0]!.rows).toBe(3);
  });

  it('adds one row when two people add the same one at once', async () => {
    const add = (starts: string) => editDashboardData(world.services, ana, { dashboard: 'schedules', version: 'draft', edit: 'schedules', key: { ext: '1004' }, values: { starts } });
    const both = await Promise.all([add('06:00'), add('06:30')]);
    expect(both.map((r) => r.inserted).sort()).toEqual([false, true]);
    // Whichever came second changed the row the first added.
    const last = both[0]!.inserted ? '06:30' : '06:00';
    expect((await read()).filter((r) => r.startsWith('1004 '))).toEqual([`1004 ${last} null null`]);
  });

  it('refuses what the page does not let change, a key that is not one, and a value of another type', async () => {
    const edit = (who: Principal, input: Record<string, unknown>) =>
      editDashboardData(world.services, who, { dashboard: 'schedules', edit: 'schedules', key: { ext: 1002 }, values: { starts: '11:00' }, ...input } as never);
    await expect(edit(luis, {})).rejects.toMatchObject({ code: 'data_edit.viewer' });
    await expect(edit(ana, { edit: 'budgets' })).rejects.toMatchObject({ code: 'data_edit.no_edit' });
    // The key names the row; it does not change, and nothing else may.
    await expect(edit(ana, { values: { ext: 2000 } })).rejects.toMatchObject({ code: 'data_edit.bad_column' });
    await expect(edit(ana, { values: { secret: 'x' } })).rejects.toMatchObject({ code: 'data_edit.bad_column' });
    await expect(edit(ana, { values: {} })).rejects.toMatchObject({ code: 'data_edit.bad_column' });
    await expect(edit(ana, { key: { starts: '10:00' } })).rejects.toMatchObject({ code: 'data_edit.bad_key' });
    await expect(edit(ana, { key: { ext: null } })).rejects.toMatchObject({ code: 'data_edit.empty_key' });
    await expect(edit(ana, { key: 'ext=1002' })).rejects.toMatchObject({ code: 'data_edit.bad_request' });
    await expect(edit(ana, { values: { starts: { sql: 'DROP TABLE schedules' } } })).rejects.toMatchObject({ code: 'data_edit.bad_value' });
    // A table read again from an address on a schedule changes there: a change here would be undone at its next refresh.
    await world.db.query("UPDATE file_tables SET source_host = 'sheets.example.com' WHERE name = 'schedules'");
    await expect(edit(ana, {})).rejects.toMatchObject({ code: 'data_edit.from_address', params: { p1: 'schedules', p2: 'sheets.example.com' } });
    await world.db.query("UPDATE file_tables SET source_host = NULL WHERE name = 'schedules'");
    await expect(edit(ana, { values: { hours: 'eight' } })).rejects.toMatchObject({ code: 'data_edit.bad_type', params: { p1: 'hours', p2: 'DOUBLE', p3: 'eight' } });
    // A whole-number column takes whole numbers: 10.5 would have been rounded without a word.
    await expect(edit(ana, { key: { ext: '1002.5' } })).rejects.toMatchObject({ code: 'data_edit.bad_type', params: { p1: 'ext', p2: 'BIGINT' } });
    // Nothing of that changed anything.
    expect(await read()).toContain('1002 10:00 14:00 4.5');
  });

  it('refuses a table the team does not have, and a page someone cannot see', async () => {
    const boards = new Dashboards(world.services, ana);
    await boards.save({ name: 'gone', doc: doc({ schedules: { table: 'nowhere', key: ['ext'], columns: ['starts'] } }), source: 'mcp' });
    await expect(editDashboardData(world.services, ana, { dashboard: 'gone', version: 'draft', edit: 'schedules', key: { ext: 1 }, values: { starts: 'x' } })).rejects.toMatchObject({
      code: 'data_edit.no_table',
    });
    // Luis cannot see Ana's draft, and a viewer changes nothing anyway; Ana in Colombia has no such dashboard.
    const anaColombia = (await authenticate(world.db, world.tokens.anaColombia))!;
    await expect(editDashboardData(world.services, anaColombia, { dashboard: 'schedules', edit: 'schedules', key: { ext: 1001 }, values: { starts: '06:00' } })).rejects.toMatchObject({
      code: 'data_edit.viewer',
    });
  });

  it('refuses someone whose area has no access to the imported files', async () => {
    await createArea(world.db, { team: 'demo/spain', name: 'Field', slug: 'field' });
    await addAreaMember(world.db, { team: 'demo/spain', area: 'field', email: 'ana@demo.com' });
    const files = await getConnection(world.db, 'demo/spain', 'files');
    await setAreaAccess(world.db, world.services.pool.box, { teamId: ana.teamId, conn: files, area: 'field', access: 'none', by: ana.userId });
    try {
      await expect(editDashboardData(world.services, ana, { dashboard: 'schedules', edit: 'schedules', key: { ext: 1001 }, values: { starts: '06:00' } })).rejects.toMatchObject({
        code: 'connection.no_access',
      });
    } finally {
      await clearAreaAccess(world.db, { teamId: ana.teamId, conn: files, area: 'field' });
      await removeAreaMember(world.db, { team: 'demo/spain', area: 'field', email: 'ana@demo.com' });
    }
  });

  it('fills in a table that starts empty: a file with only its column names', async () => {
    const empty = await importTable(world.db, world.files, world.services.pool, ana, {
      table: 'targets',
      fileName: 'targets.csv',
      ...readTable('targets.csv', new TextEncoder().encode('campaign,target\n')),
      replace: false,
    });
    expect(empty).toMatchObject({ name: 'targets', rows: 0, columns: [{ name: 'campaign', type: 'VARCHAR' }, { name: 'target', type: 'VARCHAR' }] });
    const boards = new Dashboards(world.services, ana);
    await boards.save({
      name: 'targets',
      doc: { ...doc({ targets: { table: 'targets', key: ['campaign'], columns: ['target'] } }), html: '<section data-block="Targets"><p>Targets</p></section>' },
      source: 'mcp',
    });
    const r = await editDashboardData(world.services, ana, { dashboard: 'targets', version: 'draft', edit: 'targets', key: { campaign: 'Spring' }, values: { target: 120 } });
    expect(r).toEqual({ table: 'targets', inserted: true, rows: 1 });
    const [row] = await world.files.use(ana.teamId, async (conn) => (await conn.runAndReadAll('SELECT campaign, target FROM targets')).getRowsJson());
    expect(row).toEqual(['Spring', '120']);
  });

  it('keeps every change in the activity log, with what changed', async () => {
    const { entries } = await listAudit(world.db, { organizationId: ana.organizationId, teamId: ana.teamId });
    const changes = entries.filter((e) => e.action === 'data.edit' || e.action === 'data.add');
    expect(changes.map((e) => [e.action, e.target, (e.details as { values: unknown }).values])).toEqual(
      expect.arrayContaining([
        ['data.edit', 'schedules', { starts: '08:30', hours: 8.5 }],
        ['data.add', 'schedules', { starts: '07:00', ends: null }],
      ]),
    );
  });

  it('is reached from the web app with the person\'s session, never from another site', async () => {
    const login = await app.request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ana@demo.com', password: PASSWORD }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    await app.request('http://localhost/api/me/team', {
      method: 'POST',
      headers: { host: 'localhost', origin: 'http://localhost', cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ team: 'demo/spain' }),
    });
    const send = (origin: string) =>
      app.request('http://localhost/api/dashboards/schedules/edits/schedules', {
        method: 'POST',
        headers: { host: 'localhost', origin, cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ version: 'published', key: { ext: 1002 }, values: { ends: '15:00' } }),
      });
    expect((await send('https://evil.example')).status).toBe(403);
    const ok = await send('http://localhost');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ table: 'schedules', inserted: false, rows: 4 });
    expect(await read()).toContain('1002 10:00 15:00 4.5');
  });

  it('checks the page: an edit names declared key and columns that its table shows', async () => {
    const boards = new Dashboards(world.services, ana);
    const bad = async (d: Record<string, unknown>) => (await boards.validate(d)).errors.join('\n');
    expect(await bad({ ...doc(), html: '<section data-block="A"><pt-table data="s" edit="other"></pt-table></section>' })).toMatch(/"other" is not a declared editable table/);
    expect(await bad(doc({ schedules: { table: 'schedules', key: ['ext'], columns: ['ext', 'starts'] } }))).toMatch(/"ext" is both a key and a column to change/);
    expect(await bad(doc({ schedules: { table: 'schedules', key: ['ext'], columns: ['starts', 'lunch'] } }))).toMatch(/needs the columns "lunch"/);
    expect(await bad(doc({ schedules: { table: 'Schedules!', key: ['ext'], columns: ['starts'] } }))).toMatch(/edits/);
  });
});
