import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BundleImported, BundlePlan } from '../../src/shared/api/bundles';
import { t } from '../../web/src/i18n';
import { BundleImport } from '../../web/src/pages/BundleImport';
import { fakeServer } from './fake-server';

/** Importing a dashboard exported as files: what it would do first, then what it did to each part. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const plan = (over: Partial<BundlePlan> = {}): BundlePlan => ({
  format_version: 1,
  platform: '0.3.0',
  newer: false,
  exported: 'published',
  name: 'sales',
  title: 'Sales',
  dashboard: 'new',
  blocked: null,
  choices: [
    { name: 'replica', kind: 'clickhouse' },
    { name: 'warehouse', kind: 'postgres' },
  ],
  connections: [{ name: 'analytics', kind: 'clickhouse', dialect: 'clickhouse', to: null, guessed: false, other_dialect: false }],
  datasets: [
    { name: 'valid_orders', status: 'new', connection: null, loses_certification: false },
    { name: 'sales_by_campaign', status: 'changed', connection: null, loses_certification: true },
  ],
  components: [{ tag: 'pt-x-goal-ring', status: 'new' }],
  images: 2,
  page: false,
  missing_tables: [],
  ...over,
});

const zipFile = () => new File([new Uint8Array([0x50, 0x4b, 0x05, 0x06])], 'sales.zip', { type: 'application/zip' });

describe('importing a dashboard exported as files', () => {
  it('says what it would do, and waits until each connection is chosen', async () => {
    const server = fakeServer({
      'POST /api/bundles/plan': (req) => {
        const chosen = (req.body as { connections?: Record<string, string> }).connections?.['analytics'];
        return chosen
          ? plan({
              connections: [{ name: 'analytics', kind: 'clickhouse', dialect: 'clickhouse', to: chosen, guessed: false, other_dialect: chosen === 'warehouse' }],
              datasets: plan().datasets.map((d) => ({ ...d, connection: chosen })),
            })
          : plan();
      },
    });
    render(<BundleImport file={zipFile()} onClose={() => undefined} onOpen={() => undefined} />);
    expect(await screen.findByText(t('bundle.dashboard.new'))).toBeTruthy();
    expect(screen.getByText(t('bundle.from', { title: 'Sales', version: t('bundle.version.published'), platform: '0.3.0' }))).toBeTruthy();
    expect(screen.getByText('valid_orders')).toBeTruthy();
    expect(screen.getByText(t('bundle.losesCertification'))).toBeTruthy();
    expect(screen.getByText(t('bundle.componentsReview'))).toBeTruthy();
    expect(screen.getByText(t('bundle.images.other', { n: 2 }))).toBeTruthy();
    const go = screen.getByRole('button', { name: t('bundle.import') }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);

    const user = userEvent.setup({ delay: null });
    // Another kind of database: said, with its sign.
    await user.selectOptions(screen.getByLabelText('analytics'), 'warehouse');
    expect(await screen.findByText(t('bundle.connection.dialect'))).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('analytics'), 'replica');
    await waitFor(() => expect(screen.queryByText(t('bundle.connection.dialect'))).toBeNull());
    expect(go.disabled).toBe(false);
    expect(server.to('POST /api/bundles/plan').at(-1)?.body).toMatchObject({ name: 'sales', connections: { analytics: 'replica' } });
  });

  it('says a name it may not take, and asks again under another', async () => {
    fakeServer({
      'POST /api/bundles/plan': (req) => {
        const name = (req.body as { name?: string }).name ?? 'sales';
        return plan({ name, blocked: name === 'sales' ? 'name_taken' : null, connections: [], datasets: [] });
      },
    });
    render(<BundleImport file={zipFile()} onClose={() => undefined} onOpen={() => undefined} />);
    expect(await screen.findByText(t('bundle.nameTaken'))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    const field = screen.getByLabelText(t('bundle.name'));
    await user.clear(field);
    await user.type(field, 'sales-spain{Enter}');
    await waitFor(() => expect(screen.queryByText(t('bundle.nameTaken'))).toBeNull());
    expect((screen.getByRole('button', { name: t('bundle.import') }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('then says what happened to each part, and opens the draft', async () => {
    const result: BundleImported = {
      name: 'sales',
      title: 'Sales',
      dashboard: { status: 'created', version: 1, error: null },
      datasets: [
        { name: 'valid_orders', status: 'created', error: null },
        { name: 'broken_one', status: 'failed', error: { message: 'Unknown table broken', code: null, params: null } },
      ],
      components: [{ tag: 'pt-x-goal-ring', status: 'proposed', error: null }],
      images: { saved: 2, failed: 0 },
      page: null,
    };
    const server = fakeServer({
      'POST /api/bundles/plan': () => plan({ connections: [{ name: 'analytics', kind: 'clickhouse', dialect: 'clickhouse', to: 'replica', guessed: true, other_dialect: false }] }),
      'POST /api/bundles/import': () => result,
    });
    const open = vi.fn();
    render(<BundleImport file={zipFile()} onClose={() => undefined} onOpen={open} />);
    expect(await screen.findByText(t('bundle.connection.guessed'))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('bundle.import') }));
    expect(await screen.findByText(t('bundle.done.title'))).toBeTruthy();
    expect(server.to('POST /api/bundles/import')[0]?.body).toMatchObject({ name: 'sales', connections: {} });
    const failed = screen.getByText('broken_one').closest('li')!;
    expect(within(failed).getByText(t('bundle.result.failed'))).toBeTruthy();
    expect(within(failed).getByText('Unknown table broken')).toBeTruthy();
    expect(screen.getByText(t('bundle.result.proposed'))).toBeTruthy();
    expect(screen.getByText(t('bundle.done.draft', { n: 1 }))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('bundle.open') }));
    expect(open).toHaveBeenCalledWith('sales');
  });

  it('says why a dashboard was not saved, and that importing again is safe', async () => {
    fakeServer({
      'POST /api/bundles/plan': () => plan({ connections: [], datasets: [] }),
      'POST /api/bundles/import': () => ({
        name: 'sales',
        title: 'Sales',
        dashboard: { status: 'failed', version: null, error: { message: 'Dataset "x" does not exist in this team.', code: null, params: null } },
        datasets: [],
        components: [],
        images: { saved: 0, failed: 0 },
        page: null,
      }),
    });
    render(<BundleImport file={zipFile()} onClose={() => undefined} onOpen={() => undefined} />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('bundle.import') }));
    expect(await screen.findByText(t('bundle.done.failedTitle'))).toBeTruthy();
    expect(screen.getByText(t('bundle.done.failed', { error: 'Dataset "x" does not exist in this team.' }))).toBeTruthy();
    expect(screen.getByText(t('bundle.done.retry'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('bundle.open') })).toBeNull();
  });
});
