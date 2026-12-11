import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DatasetExtract } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { Extracts } from '../../web/src/pages/AdminExtracts';
import { fakeServer } from './fake-server';

/** Scheduled extracts in the team's datasets: how each went, and setting a new one that runs at once. */

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const BASE = '/api/admin/teams/demo/spain/extracts';
const extract = (more: Partial<DatasetExtract> = {}): DatasetExtract => ({
  id: 'e1',
  dataset: 'queues_now',
  table: 'queues_history',
  mode: 'append',
  every_minutes: 15,
  keep_days: 30,
  created_by: 'Ana',
  next_run_at: new Date(Date.now() + 600_000).toISOString(),
  last_run_at: new Date().toISOString(),
  last_status: 'ok',
  last_error: null,
  last_rows: 12,
  paused: false,
  ...more,
});

describe('scheduled extracts', () => {
  it('say how each one goes, and run, pause and go on request', async () => {
    const server = fakeServer({
      [`GET ${BASE}`]: () => ({
        extracts: [extract(), extract({ id: 'e2', dataset: 'sales', table: 'sales_copy', mode: 'replace', keep_days: null, every_minutes: 1440, last_status: 'failed', last_error: 'The replica did not answer.' })],
      }),
      [`POST ${BASE}/e1/run`]: () => ({ extract: extract() }),
      [`PATCH ${BASE}/e2`]: () => ({ extract: extract({ id: 'e2', paused: true }) }),
    });
    render(<Extracts team="demo/spain" datasets={['queues_now', 'sales']} />);
    const table = await screen.findByRole('table', { name: t('ext.title') });
    const [, first, second] = within(table).getAllByRole('row');
    expect(within(first!).getByText(new RegExp(t('ext.rows.other', { n: '12' })))).toBeTruthy();
    expect(within(first!).getByText(new RegExp(t('ext.every.minutes', { n: 15 })))).toBeTruthy();
    expect(within(second!).getByText('The replica did not answer.')).toBeTruthy();
    expect(within(second!).getByText(t('ext.failed'))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    await user.click(within(first!).getByRole('button', { name: new RegExp(`${t('ext.run')}\\s*queues_history`) }));
    await waitFor(() => expect(server.to(`POST ${BASE}/e1/run`)).toHaveLength(1));
    await user.click(within(second!).getByRole('button', { name: new RegExp(`${t('ext.pause')}\\s*sales_copy`) }));
    await waitFor(() => expect(server.to(`PATCH ${BASE}/e2`)[0]?.body).toEqual({ paused: true }));
  });

  it('show a run that goes on in the background, and ask again until it ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let asked = 0;
    fakeServer({
      [`GET ${BASE}`]: () => {
        asked += 1;
        return { extracts: [extract(asked === 1 ? { run_state: 'running' } : { run_state: null, last_rows: 20 })] };
      },
    });
    render(<Extracts team="demo/spain" datasets={['queues_now']} />);
    const table = await screen.findByRole('table', { name: t('ext.title') });
    expect(within(table).getByRole('status').textContent).toBe(t('ext.running'));
    expect((within(table).getByRole('button', { name: new RegExp(`${t('ext.run')}\\s*queues_history`) }) as HTMLButtonElement).disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    await waitFor(() => expect(within(table).getByText(new RegExp(t('ext.rows.other', { n: '20' })))).toBeTruthy());
    expect(within(table).queryByRole('status')).toBeNull();
    // Nothing goes on any more: the list is not asked again.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked).toBe(2);
  });

  it('sets a new one, as a history kept some days, and runs it at once', async () => {
    const server = fakeServer({
      [`GET ${BASE}`]: () => ({ extracts: [] }),
      [`POST ${BASE}`]: () => ({ extract: extract({ id: 'new', last_status: null }) }),
      [`POST ${BASE}/new/run`]: () => ({ extract: extract({ id: 'new' }) }),
    });
    render(<Extracts team="demo/spain" datasets={['queues_now', 'sales']} />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('ext.new') }));
    expect((screen.getByLabelText(t('ext.table')) as HTMLInputElement).value).toBe('queues_now_history');
    await user.selectOptions(screen.getByLabelText(t('ext.keep')), '90');
    await user.click(screen.getByRole('button', { name: t('ext.create') }));
    await waitFor(() => expect(server.to(`POST ${BASE}/new/run`)).toHaveLength(1));
    expect(server.to(`POST ${BASE}`)[0]?.body).toEqual({ dataset: 'queues_now', table: 'queues_now_history', mode: 'append', every_minutes: 15, keep_days: 90 });
    // A copy keeps no days.
    await user.click(screen.getByRole('button', { name: t('ext.new') }));
    await user.click(screen.getByRole('radio', { name: new RegExp(t('ext.mode.replace')) }));
    expect(screen.queryByLabelText(t('ext.keep'))).toBeNull();
  });

  it('sets one that reads only new rows: its parameter and column from the dataset, keys and how far back', async () => {
    const server = fakeServer({
      [`GET ${BASE}`]: () => ({ extracts: [] }),
      'GET /api/admin/teams/demo/spain/datasets/events_since': () => ({
        name: 'events_since',
        parameters: [
          { name: 'since', type: 'datetime' },
          { name: 'region', type: 'string' },
        ],
        columns: [
          { name: 'id', type: 'BIGINT' },
          { name: 'name', type: 'VARCHAR' },
          { name: 'updated_at', type: 'TIMESTAMP' },
        ],
      }),
      'GET /api/admin/teams/demo/spain/datasets/queues_now': () => ({ name: 'queues_now', parameters: [{ name: 'region', type: 'string' }], columns: [{ name: 'queue', type: 'VARCHAR' }] }),
      [`POST ${BASE}`]: () => ({ extract: extract({ id: 'new', mode: 'incremental', last_status: null }) }),
      [`POST ${BASE}/new/run`]: () => ({ extract: extract({ id: 'new' }) }),
    });
    render(<Extracts team="demo/spain" datasets={['queues_now', 'events_since']} />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('ext.new') }));
    await user.click(screen.getByRole('radio', { name: new RegExp(t('ext.mode.incremental')) }));
    // A dataset with no parameter that can carry a watermark says what to add.
    expect(await screen.findByText(t('ext.inc.noParam', { dataset: 'queues_now' }))).toBeTruthy();
    expect((screen.getByRole('button', { name: t('ext.create') }) as HTMLButtonElement).disabled).toBe(true);
    await user.selectOptions(screen.getByLabelText(t('ext.dataset')), 'events_since');
    expect((screen.getByLabelText(t('ext.table')) as HTMLInputElement).value).toBe('events_since_copy');
    // Its only such parameter, and a column of its type, are chosen for the person.
    await waitFor(() => expect((screen.getByLabelText(t('ext.inc.param')) as HTMLSelectElement).value).toBe('since'));
    expect((screen.getByLabelText(t('ext.inc.column')) as HTMLSelectElement).value).toBe('updated_at');
    expect(screen.getByText(/WHERE updated_at >= \{since:DateTime\} ORDER BY updated_at/)).toBeTruthy();
    await user.type(screen.getByLabelText(t('ext.inc.start')), '2026-12-01');
    // How far back is for keyed extracts.
    expect(screen.queryByLabelText(t('ext.inc.overlap'))).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'id' }));
    await user.selectOptions(screen.getByLabelText(t('ext.inc.overlap')), '1440');
    await user.click(screen.getByRole('button', { name: t('ext.create') }));
    await waitFor(() => expect(server.to(`POST ${BASE}/new/run`)).toHaveLength(1));
    expect(server.to(`POST ${BASE}`)[0]?.body).toEqual({
      dataset: 'events_since',
      table: 'events_since_copy',
      mode: 'incremental',
      every_minutes: 15,
      incremental: { column: 'updated_at', param: 'since', start_from: '2026-12-01', keys: ['id'], overlap_minutes: 1440 },
    });
  });

  it('say where an incremental one stands, and read it again from a value', async () => {
    const incremental = { column: 'updated_at', param: 'since', type: 'datetime' as const, keys: ['id'], overlap_minutes: 0, start_from: '2026-12-01 00:00:00', watermark: '2026-12-04 09:30:00', behind: true };
    const server = fakeServer({
      [`GET ${BASE}`]: () => ({ extracts: [extract({ mode: 'incremental', keep_days: null, table: 'events_copy', incremental })] }),
      [`PATCH ${BASE}/e1`]: () => ({ extract: extract() }),
      [`POST ${BASE}/e1/run`]: () => ({ extract: extract() }),
    });
    render(<Extracts team="demo/spain" datasets={['events_since']} />);
    const table = await screen.findByRole('table', { name: t('ext.title') });
    expect(within(table).getByText(new RegExp(t('ext.inc.upTo', { column: 'updated_at', value: '2026-12-04 09:30:00' })))).toBeTruthy();
    expect(within(table).getByText(t('ext.inc.behind'))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    await user.click(within(table).getByRole('button', { name: new RegExp(`${t('ext.inc.reread')}\\s*events_copy`) }));
    const from = screen.getByLabelText(t('ext.inc.rereadFrom', { column: 'updated_at' })) as HTMLInputElement;
    expect(from.value).toBe('2026-12-04 09:30:00');
    await user.clear(from);
    await user.type(from, '2026-12-03');
    await user.click(screen.getByRole('button', { name: t('ext.inc.rereadGo') }));
    await waitFor(() => expect(server.to(`POST ${BASE}/e1/run`)).toHaveLength(1));
    expect(server.to(`PATCH ${BASE}/e1`)[0]?.body).toEqual({ read_from: '2026-12-03' });
  });
});
