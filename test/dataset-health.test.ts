import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authenticate, type Principal } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { newestUntil, runDueHealthChecks, statusOf } from '../src/dataset-health.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, sampleDashboard, type World } from './helpers.js';

/** How fresh a dataset's data is: the newest row of the column that dates it, against how often it should arrive. */

describe('a newest value', () => {
  it('counts a day to its end and a time as itself, read as UTC without a zone', () => {
    expect(newestUntil('2026-12-08')?.toISOString()).toBe('2026-12-09T00:00:00.000Z');
    expect(newestUntil('2026-12-08 14:30:00')?.toISOString()).toBe('2026-12-08T14:30:00.000Z');
    expect(newestUntil('2026-12-08T14:30:00+02:00')?.toISOString()).toBe('2026-12-08T12:30:00.000Z');
    expect(newestUntil('yesterday')).toBeNull();
    expect(newestUntil(null)).toBeNull();
  });

  it('is on time within the hours expected, late past them, and says when there are no rows or no date', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    expect(statusOf('2026-12-09', 10, 24, now).status).toBe('ok');
    expect(statusOf('2026-12-08', 10, 24, now).status).toBe('late');
    expect(statusOf('2026-12-10 11:30:00', 10, 1, now).status).toBe('ok');
    expect(statusOf('2026-12-10 10:30:00', 10, 1, now).status).toBe('late');
    expect(statusOf(null, 0, 24, now).status).toBe('empty');
    expect(statusOf('n/a', 3, 24, now)).toEqual({ status: 'failed', detail: 'The newest value (n/a) is not a date or a time.' });
  });
});

describe('a dataset’s freshness', () => {
  let world: World;
  let newest = '2026-12-01';
  const who: Record<string, Principal> = {};
  const ws = (name: string) => new Workspace(world.services, who[name]!);
  beforeAll(async () => {
    world = await buildWorld({ rows: (sql) => (sql.includes('max(q.') ? [[newest, 7]] : Array.from({ length: 7 }, (_, i) => [`campaign_${i}`, i * 10])) });
    who['ana'] = (await authenticate(world.db, world.tokens.anaSpain))!;
    who['luis'] = (await authenticate(world.db, world.tokens.luisSpain))!;
    await ws('ana').saveDataset(DATASET);
    // A dataset whose rows are dated: its day column.
    await world.db.query(`UPDATE datasets SET columns = $1 WHERE name = 'sales_by_campaign'`, [
      JSON.stringify([
        { name: 'campaign', type: 'String' },
        { name: 'sales', type: 'UInt64' },
        { name: 'day', type: 'Date' },
      ]),
    ]);
    const boards = new Dashboards(world.services, who['ana']!);
    const saved = await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
    await boards.publish('sales', 'team', saved.version);
  });
  afterAll(async () => {
    await world?.db.close();
  });

  it('is asked for on a column of dates, within hours offered, by those who keep datasets, and checked at once', async () => {
    await expect(ws('ana').setFreshness('sales_by_campaign', { column: 'sales', within_hours: 24 })).rejects.toMatchObject({ code: 'dataset.not_a_time' });
    await expect(ws('ana').setFreshness('sales_by_campaign', { column: 'day', within_hours: 5 })).rejects.toMatchObject({ code: 'dataset.freshness_hours' });
    await expect(ws('luis').setFreshness('sales_by_campaign', { column: 'day', within_hours: 24 })).rejects.toMatchObject({ code: 'dataset.viewer' });
    world.calls.length = 0;
    const set = await ws('ana').setFreshness('sales_by_campaign', { column: 'day', within_hours: 24 });
    expect(set.freshness).toMatchObject({ column: 'day', within_hours: 24, status: 'late', newest: '2026-12-01', rows: 7 });
    // One query: the newest value and the rows, over the dataset as it runs.
    expect(world.calls).toHaveLength(1);
    expect(world.calls[0]!.sql).toMatch(/SELECT max\(q\."day"\) AS newest, count\(\*\) AS row_count FROM \(/);
    expect((await world.db.query<{ source: string }>("SELECT source FROM query_log WHERE source = 'health'")).length).toBe(1);
  });

  it('is said where the data is read: the dataset, the list, the assistant, and its dashboards', async () => {
    expect((await ws('luis').datasetDetail('sales_by_campaign')).freshness).toMatchObject({ status: 'late', newest: '2026-12-01' });
    expect((await ws('luis').listDatasets()).datasets[0]).toMatchObject({ name: 'sales_by_campaign', freshness: 'late' });
    const data = await new Dashboards(world.services, who['luis']!).data('sales', undefined, {});
    expect(data.late).toEqual([{ source: 'sales', label: 'sales', newest: '2026-12-01', within_hours: 24 }]);
  });

  it('is checked again every hour, once across processes, as whoever asked for it', async () => {
    newest = new Date().toISOString().slice(0, 10);
    // Not due yet: checked a moment ago.
    expect(await runDueHealthChecks(world.services)).toBe(0);
    const later = new Date(Date.now() + 61 * 60_000);
    expect(await runDueHealthChecks(world.services, later)).toBe(1);
    expect((await ws('ana').datasetDetail('sales_by_campaign')).freshness).toMatchObject({ status: 'ok', newest });
    expect((await new Dashboards(world.services, who['luis']!).data('sales', undefined, {})).late).toBeUndefined();
    // Stopped: no more checks, nothing said.
    await ws('ana').setFreshness('sales_by_campaign', null);
    expect((await ws('ana').datasetDetail('sales_by_campaign')).freshness).toBeUndefined();
    expect(await runDueHealthChecks(world.services, new Date(Date.now() + 3 * 3_600_000))).toBe(0);
  });
});
