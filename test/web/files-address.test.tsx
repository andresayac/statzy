import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FileSourceView, FilesState, ImportedTable } from '../../web/src/api';
import { plural, t } from '../../web/src/i18n';
import { FilesPanel, tableNameForAddress } from '../../web/src/pages/FilesPanel';
import { ConfirmHost, formatEvery } from '../../web/src/ui';
import { fakeServer } from './fake-server';

/** Importing a file from an address, read again on a schedule, and what Files shows and lets change of it. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const source: FileSourceView = {
  host: 'sheets.example.com',
  every_minutes: 360,
  paused: false,
  next_refresh_at: '2026-12-10T18:00:00.000Z',
  last_refresh_at: '2026-12-10T12:00:00.000Z',
  status: 'ok',
  error: null,
  error_code: null,
  error_params: null,
  set_by: 'Ana',
};

const targets: ImportedTable = {
  name: 'targets',
  file_name: 'Targets - Sheet1.csv',
  rows: 2,
  columns: [
    { name: 'store', type: 'VARCHAR' },
    { name: 'target', type: 'BIGINT' },
  ],
  imported_by: 'Ana',
  imported_at: '2026-12-10T12:00:00.000Z',
  source,
};

const state = (tables: ImportedTable[] = [], can_import = true): FilesState => ({
  available: true,
  connection: 'files',
  tables,
  can_import,
  limits: { bytes: 25 * 1024 * 1024, rows: 200_000, columns: 100, tables: 50 },
});

describe('a table name from an address', () => {
  it('is the file’s name, unless the address ends in a word that says nothing of it', () => {
    expect(tableNameForAddress('https://files.example.com/exports/Stock 2026.csv')).toBe('stock_2026');
    expect(tableNameForAddress('https://files.example.com/exports/St%C3%B6ck.json?x=1')).toBe('stock');
    expect(tableNameForAddress('https://docs.example.com/spreadsheets/d/e/2PACX-1vQ/pub?output=csv')).toBe('imported_sheet');
    expect(tableNameForAddress('https://files.example.com/')).toBe('imported_sheet');
    expect(tableNameForAddress('not yet')).toBe('');
  });
});

describe('importing from an address', () => {
  it('names the table after the address, asks how often, and says when it reads it again', async () => {
    const server = fakeServer({
      'GET /api/files': () => state(),
      'POST /api/files/url': () => ({ ...targets, connection: 'files', warnings: [], source: { ...source, every_minutes: 1440 } }),
    });
    render(<FilesPanel compact />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('radio', { name: t('files.from.address') }));
    const address = screen.getByLabelText(t('files.address'));
    await user.type(address, 'http://files.example.com/targets.csv');
    // Only https: the button waits for it, and the form says why.
    expect(screen.getByText(t('files.address.https'))).toBeTruthy();
    expect((screen.getByRole('button', { name: t('files.import') }) as HTMLButtonElement).disabled).toBe(true);
    await user.clear(address);
    await user.type(address, 'https://files.example.com/targets.csv');
    expect((screen.getByLabelText(t('files.table')) as HTMLInputElement).value).toBe('targets');
    expect(screen.getByText(t('files.address.public'))).toBeTruthy();
    await user.selectOptions(screen.getByLabelText(t('files.address.every')), formatEvery(1440));
    await user.click(screen.getByRole('button', { name: t('files.import') }));
    await waitFor(() => expect(server.to('POST /api/files/url')).toHaveLength(1));
    expect(server.to('POST /api/files/url')[0]!.body).toEqual({ url: 'https://files.example.com/targets.csv', table: 'targets', replace: false, every_minutes: 1440 });
    await screen.findByText(t('files.address.done', { every: formatEvery(1440) }));
    expect(
      screen.getByText(t('files.imported', { name: 'targets', rows: plural(2, 'count.rows.one', 'count.rows.other'), columns: plural(2, 'count.columns.one', 'count.columns.other') })),
    ).toBeTruthy();
  });

  it('keeps the name a person gave while the address changes', async () => {
    fakeServer({ 'GET /api/files': () => state() });
    render(<FilesPanel compact />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('radio', { name: t('files.from.address') }));
    const table = screen.getByLabelText(t('files.table')) as HTMLInputElement;
    await user.type(table, 'budgets');
    await user.type(screen.getByLabelText(t('files.address')), 'https://files.example.com/other.csv');
    expect(table.value).toBe('budgets');
  });
});

describe('a table read from an address', () => {
  it('shows where it comes from and how often, and is read again on request', async () => {
    const server = fakeServer({
      'GET /api/files': () => state([targets]),
      'POST /api/files/targets/refresh': () => ({ source, imported: null }),
      'PUT /api/files/targets/source': () => ({ ...source, paused: true, next_refresh_at: null }),
    });
    render(<FilesPanel />);
    const user = userEvent.setup({ delay: null });
    await screen.findByText(t('files.source.from', { host: 'sheets.example.com' }));
    const every = screen.getByRole('combobox', { name: t('files.source.every', { name: 'targets' }) }) as HTMLSelectElement;
    expect(every.value).toBe('360');
    await user.click(screen.getByRole('button', { name: t('files.source.refreshTable', { name: 'targets' }) }));
    await waitFor(() => expect(server.to('POST /api/files/targets/refresh')).toHaveLength(1));
    await user.selectOptions(every, t('files.source.paused'));
    await waitFor(() => expect(server.to('PUT /api/files/targets/source')[0]?.body).toEqual({ paused: true }));
  });

  it('stops reading from the address only once the person confirms', async () => {
    const server = fakeServer({ 'GET /api/files': () => state([targets]), 'DELETE /api/files/targets/source': () => ({ ok: true }) });
    render(
      <>
        <ConfirmHost />
        <FilesPanel />
      </>,
    );
    const user = userEvent.setup({ delay: null });
    const every = (await screen.findByRole('combobox', { name: t('files.source.every', { name: 'targets' }) })) as HTMLSelectElement;
    await user.selectOptions(every, t('files.source.stop'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(t('files.source.confirmStop', { name: 'targets', host: 'sheets.example.com' }));
    await user.click(within(dialog).getByRole('button', { name: t('files.source.stop') }));
    await waitFor(() => expect(server.to('DELETE /api/files/targets/source')).toHaveLength(1));
  });

  it('says in the reader’s words why the last refresh failed; viewers see it without the controls', async () => {
    const failed = {
      ...targets,
      source: { ...source, status: 'failed' as const, error: 'The file no longer has the column(s) target, …', error_code: 'file_source.columns_gone', error_params: { p1: 'target' } },
    };
    fakeServer({ 'GET /api/files': () => state([failed], false) });
    render(<FilesPanel />);
    await screen.findByText(t('files.source.failed'));
    expect(screen.getByText(/The file no longer has the column\(s\) target/)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: t('files.source.refreshTable', { name: 'targets' }) })).toBeNull();
    expect(screen.getByText(`· ${formatEvery(360)}`)).toBeTruthy();
  });
});
