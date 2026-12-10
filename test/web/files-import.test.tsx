import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FilesState } from '../../web/src/api';
import { plural, t } from '../../web/src/i18n';
import { FilesPanel } from '../../web/src/pages/FilesPanel';
import { fakeServer } from './fake-server';

/** Importing a file as a table: what the form says about cells the import left empty. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const state: FilesState = {
  available: true,
  connection: 'files',
  tables: [],
  can_import: true,
  limits: { bytes: 25 * 1024 * 1024, rows: 200_000, columns: 100, tables: 50 },
};

const imported = {
  name: 'forecast',
  file_name: 'forecast.xlsx',
  rows: 12,
  columns: [
    { name: 'store', type: 'VARCHAR' },
    { name: 'units', type: 'BIGINT' },
  ],
  imported_by: 'Ana',
  imported_at: '2026-12-09T10:00:00.000Z',
  connection: 'files',
  warnings: [],
};

const importing = async (answer: object) => {
  const server = fakeServer({ 'GET /api/files': () => state, 'POST /api/files': () => answer });
  render(<FilesPanel compact />);
  const user = userEvent.setup({ delay: null });
  await user.upload(await screen.findByLabelText(t('files.file')), new File(['workbook'], 'forecast.xlsx'));
  await user.click(screen.getByRole('button', { name: t('files.import') }));
  await waitFor(() => expect(server.to('POST /api/files')).toHaveLength(1));
  await screen.findByText(
    t('files.imported', { name: 'forecast', rows: plural(12, 'count.rows.one', 'count.rows.other'), columns: plural(2, 'count.columns.one', 'count.columns.other') }),
  );
};

const left = (n: number) => plural(n, 'files.uncalculated.one', 'files.uncalculated.other', { n: n.toLocaleString('en') });
const worked = (n: number) => plural(n, 'files.calculated.one', 'files.calculated.other', { n: n.toLocaleString('en') });

describe('importing a workbook whose formulas have no results in the file', () => {
  it('says how many the platform worked out, and how many it left empty and what to do', async () => {
    await importing({ ...imported, formulas_calculated: 1260, formulas_without_result: 35 });
    expect(screen.getByText(worked(1260))).toBeTruthy();
    expect(screen.getByText(left(35))).toBeTruthy();
    expect(worked(1)).toMatch(/^The file did not hold the result of 1 formula: the platform worked it out/);
    expect(left(35)).toMatch(/^35 cells hold formulas .* could not work out, .* save it and import it again\.$/);
    expect(left(1)).toMatch(/^1 cell holds a formula /);
  });

  it('only says it worked them out when it worked them all out', async () => {
    await importing({ ...imported, formulas_calculated: 35, formulas_without_result: 0 });
    expect(screen.getByText(worked(35))).toBeTruthy();
    expect(screen.queryByText(/could not work out/)).toBeNull();
  });

  it('says nothing of it when the file held every result', async () => {
    await importing({ ...imported, formulas_calculated: 0, formulas_without_result: 0 });
    expect(screen.queryByText(/formula/)).toBeNull();
  });
});
