import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Metric } from '../../src/shared/api/metrics';
import { t } from '../../web/src/i18n';
import { MetricsPanel } from '../../web/src/pages/MetricsPanel';
import { fakeServer } from './fake-server';

/** The team's catalog of metrics in Data › Metrics: read by everyone, written by editors, certified by leads. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const metric = (over: Partial<Metric> = {}): Metric => ({
  name: 'revenue',
  title: 'Revenue',
  definition: 'Paid orders, after returns.',
  dataset: 'orders',
  column: 'amount',
  aggregate: 'sum',
  where: "status == 'paid'",
  format: 'money:EUR',
  better: 'up',
  synonyms: ['Sales'],
  status: 'certified',
  certified_by: 'Ana',
  certified_at: new Date().toISOString(),
  by_assistant: false,
  updated_by: 'Ana',
  updated_at: new Date().toISOString(),
  ...over,
});

const datasets = [
  { name: 'orders', certified: true, columns: [{ name: 'amount', type: 'Float64' }, { name: 'status', type: 'String' }] },
  { name: 'visits', certified: false, columns: [{ name: 'day', type: 'Date' }, { name: 'visits', type: 'UInt64' }] },
];

describe('the catalog of metrics', () => {
  it('says each metric, how it is worked out and where it stands', async () => {
    fakeServer({
      'GET /api/metrics': () => ({
        metrics: [metric(), metric({ name: 'visitors', title: 'Visitors', dataset: 'visits', column: null, aggregate: 'count', where: null, status: 'stale', synonyms: [] }), metric({ name: 'avg_order', title: 'Average order', aggregate: 'avg', where: null, status: 'draft', by_assistant: true, certified_by: null, certified_at: null, synonyms: [] })],
        can_edit: false,
        can_certify: false,
        datasets,
      }),
    });
    render(<MetricsPanel />);
    const revenue = (await screen.findByText('Revenue')).closest('tr')!;
    expect(within(revenue).getByText(`${t('metric.figure', { what: t('metric.figure.sum', { column: 'amount' }), dataset: 'orders' })}${t('metric.figure.where', { where: "status == 'paid'" })}`)).toBeTruthy();
    expect(within(revenue).getByText(t('metric.status.certified'))).toBeTruthy();
    expect(within(revenue).getByText(t('metric.alsoCalled', { words: 'Sales' }))).toBeTruthy();
    const visitors = screen.getByText('Visitors').closest('tr')!;
    expect(within(visitors).getByText(t('metric.figure', { what: t('metric.figure.rows'), dataset: 'visits' }))).toBeTruthy();
    expect(within(visitors).getByText(t('metric.status.stale'))).toBeTruthy();
    expect(within(screen.getByText('Average order').closest('tr')!).getByText(t('metric.byAssistant'))).toBeTruthy();
    // A reader changes nothing.
    expect(screen.queryByRole('button', { name: t('metric.new') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('metric.certify.label', { title: 'Visitors' }) })).toBeNull();
  });

  it('a lead certifies a draft and one whose dataset changed', async () => {
    const server = fakeServer({
      'GET /api/metrics': () => ({ metrics: [metric({ status: 'stale' })], can_edit: true, can_certify: true, datasets }),
      'POST /api/metrics/revenue/certify': () => ({ metric: metric() }),
    });
    render(<MetricsPanel />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('metric.certify.label', { title: 'Revenue' }) }));
    await waitFor(() => expect(server.to('POST /api/metrics/revenue/certify')[0]?.body).toEqual({ on: true }));
  });

  it('an editor writes one, works it out first, and saves it as a draft', async () => {
    const server = fakeServer({
      'GET /api/metrics': () => ({ metrics: [], can_edit: true, can_certify: false, datasets }),
      'POST /api/metrics/preview': () => ({ preview: { value: 1234.5, rows: 10, kept: 4, truncated: false } }),
      'POST /api/metrics': (req) => ({ metric: metric({ ...(req.body as object), status: 'draft' }) }),
    });
    render(<MetricsPanel />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('metric.new') }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(t('metric.field.title')), 'Net revenue');
    expect((within(dialog).getByLabelText(t('metric.field.name')) as HTMLInputElement).value).toBe('net_revenue');
    await user.type(within(dialog).getByLabelText(t('metric.field.where')), "status == 'paid'");
    await user.type(within(dialog).getByLabelText(t('metric.field.format')), 'money:EUR');
    await user.type(within(dialog).getByLabelText(t('metric.field.synonyms')), 'Sales, turnover');
    await user.click(within(dialog).getByRole('button', { name: t('metric.preview') }));
    expect(await within(dialog).findByText(t('metric.preview.kept', { kept: 4, rows: 10 }))).toBeTruthy();
    expect(within(dialog).getByText(/1,234\.50/)).toBeTruthy();
    // Counting rows needs no column; another aggregate takes one back.
    await user.selectOptions(within(dialog).getByLabelText(t('metric.field.aggregate')), 'count');
    await user.selectOptions(within(dialog).getByLabelText(t('metric.field.column')), '');
    await user.selectOptions(within(dialog).getByLabelText(t('metric.field.aggregate')), 'sum');
    expect((within(dialog).getByLabelText(t('metric.field.column')) as HTMLSelectElement).value).toBe('amount');
    await user.click(within(dialog).getByRole('button', { name: t('metric.create') }));
    await waitFor(() =>
      expect(server.to('POST /api/metrics')[0]?.body).toEqual({
        name: 'net_revenue',
        title: 'Net revenue',
        definition: '',
        dataset: 'orders',
        column: 'amount',
        aggregate: 'sum',
        where: "status == 'paid'",
        format: 'money:EUR',
        better: null,
        synonyms: ['Sales', 'turnover'],
      }),
    );
  });
});
