import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authenticate, type Principal } from '../src/auth.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, type World } from './helpers.js';

/** A dataset's dictionary: what each column means, written or accepted by people, suggested by the assistant. */

let world: World;
const who: Record<string, Principal> = {};
const ws = (name: string) => new Workspace(world.services, who[name]!);

beforeAll(async () => {
  world = await buildWorld();
  who['ana'] = (await authenticate(world.db, world.tokens.anaSpain))!;
  who['luis'] = (await authenticate(world.db, world.tokens.luisSpain))!;
  await ws('ana').saveDataset(DATASET);
});
afterAll(async () => {
  await world?.db.close();
});

describe('notes on a dataset’s columns', () => {
  it('are written by those who keep datasets, for columns it has, and read with the dataset', async () => {
    await ws('ana').noteColumns('sales_by_campaign', { notes: { campaign: '  The campaign’s name as the ad platform writes it.  ', sales: 'Orders paid, returns left out.' } });
    const detail = await ws('luis').datasetDetail('sales_by_campaign');
    expect(detail.columns).toEqual([
      { name: 'campaign', type: 'String', note: 'The campaign’s name as the ad platform writes it.' },
      { name: 'sales', type: 'UInt64', note: 'Orders paid, returns left out.' },
    ]);
    // Taken away with null; a column it does not have, or a reader, is refused.
    await ws('ana').noteColumns('sales_by_campaign', { notes: { sales: null } });
    expect((await ws('ana').datasetDetail('sales_by_campaign')).columns[1]).toEqual({ name: 'sales', type: 'UInt64' });
    await expect(ws('ana').noteColumns('sales_by_campaign', { notes: { revenue: 'x' } })).rejects.toMatchObject({ code: 'dataset.no_column' });
    await expect(ws('luis').noteColumns('sales_by_campaign', { notes: { sales: 'x' } })).rejects.toMatchObject({ code: 'dataset.viewer' });
    await expect(ws('ana').noteColumns('nope', { notes: {} })).rejects.toMatchObject({ code: 'dataset.not_found' });
  });

  it('suggested by the assistant wait until someone uses or drops them, never read as facts before', async () => {
    const r = await ws('ana').suggestNotes('sales_by_campaign', { sales: 'Paid orders in the period.', campaign: 'The campaign’s name as the ad platform writes it.' });
    // The same as the note it has is no suggestion.
    expect(r.suggested).toBe(1);
    let detail = await ws('ana').datasetDetail('sales_by_campaign');
    expect(detail.suggested_notes).toEqual({ sales: 'Paid orders in the period.' });
    expect(detail.columns[1]).toEqual({ name: 'sales', type: 'UInt64' });
    // Used: the note, the suggestion settled.
    await ws('ana').noteColumns('sales_by_campaign', { notes: { sales: 'Paid orders in the period.' } });
    detail = await ws('ana').datasetDetail('sales_by_campaign');
    expect(detail.columns[1]).toEqual({ name: 'sales', type: 'UInt64', note: 'Paid orders in the period.' });
    expect(detail.suggested_notes).toBeUndefined();
    // Dropped: gone, the note as it was.
    await ws('ana').suggestNotes('sales_by_campaign', { sales: 'Something else.' });
    await ws('ana').noteColumns('sales_by_campaign', { notes: {}, dismiss: ['sales'] });
    detail = await ws('ana').datasetDetail('sales_by_campaign');
    expect(detail.suggested_notes).toBeUndefined();
    expect(detail.columns[1]).toEqual({ name: 'sales', type: 'UInt64', note: 'Paid orders in the period.' });
  });

  it('stay with the dataset through a new version of its query', async () => {
    await ws('ana').saveDataset({ ...DATASET, sql: `${DATASET.sql} ORDER BY sales DESC` });
    expect((await ws('ana').datasetDetail('sales_by_campaign')).columns.map((c) => ('note' in c ? c.note : null))).toEqual(['The campaign’s name as the ad platform writes it.', 'Paid orders in the period.']);
  });
});
