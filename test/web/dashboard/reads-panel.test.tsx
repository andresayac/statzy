import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../../web/src/i18n';
import { ReadsPanel } from '../../../web/src/pages/dashboard/ReadsPanel';
import { Fail, fakeServer } from '../fake-server';

/** How often a dashboard was opened lately, for those who may change it: counts over 30 or 90 days, never names. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the reads of a dashboard', () => {
  it('counts opens, readers and opens through links over the period chosen', async () => {
    const server = fakeServer({
      'GET /api/dashboards/sales/usage': (req) =>
        req.query.get('days') === '90' ? { days: 90, opens: 1240, readers: 31, link_opens: 7 } : { days: 30, opens: 12, readers: 4, link_opens: 0 },
    });
    render(<ReadsPanel name="sales" />);
    expect(screen.getByRole('heading', { name: t('reads.title') })).toBeTruthy();
    const facts = async () => (await screen.findAllByRole('definition'))[0]!.closest('dl')!.textContent;
    expect(await facts()).toBe(`${t('usage.col.opens')}12${t('usage.col.readers')}4${t('reads.links')}0`);
    await userEvent.setup().selectOptions(screen.getByLabelText(t('usage.period')), '90');
    expect(await screen.findByText((1240).toLocaleString())).toBeTruthy();
    expect(await facts()).toBe(`${t('usage.col.opens')}${(1240).toLocaleString()}${t('usage.col.readers')}31${t('reads.links')}7`);
    expect(server.to('GET /api/dashboards/sales/usage').map((r) => r.query.get('days'))).toEqual(['30', '90']);
  });

  it('says when nobody opened it, and why it could not read', async () => {
    fakeServer({ 'GET /api/dashboards/quiet/usage': () => ({ days: 30, opens: 0, readers: 0, link_opens: 0 }) });
    const view = render(<ReadsPanel name="quiet" />);
    expect(await screen.findByText(t('reads.none'))).toBeTruthy();
    view.unmount();
    fakeServer({ 'GET /api/dashboards/other/usage': () => new Fail(403, 'Only those who may change a dashboard see how often it is read.') });
    render(<ReadsPanel name="other" />);
    expect(await screen.findByText('Only those who may change a dashboard see how often it is read.')).toBeTruthy();
  });
});
