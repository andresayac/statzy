import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../../web/src/i18n';
import { SendToMe } from '../../../web/src/pages/dashboard/SendToMe';
import { fakeServer } from '../fake-server';

/** "Send it to me": a reader has the dashboard sent to themselves on a schedule, and stops it. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const delivery = { id: 's1', frequency: 'daily', weekday: null, month_day: null, hour: 7, paused: false, next_run_at: '2026-12-11T06:00:00Z' };

describe('send it to me', () => {
  it('sends the dashboard weekly with a view’s filters, and stops one already set', async () => {
    let deliveries = [delivery];
    const server = fakeServer({
      'GET /api/dashboards/sales/subscriptions': () => ({ mail: true, pdf: false, published: true, time_zone: 'Europe/Madrid', can_create: true, deliveries }),
      'GET /api/dashboards/sales/views': () => ({ views: [{ id: 'v1', name: 'North', query: 'region=North', mine: true, shared: false, is_default: false, owner: 'Luis' }] }),
      'POST /api/dashboards/sales/subscriptions': () => ({ id: 's2' }),
      'DELETE /api/schedules/s1': () => {
        deliveries = [];
        return { ok: true };
      },
    });
    render(<SendToMe name="sales" title="Sales" onClose={() => undefined} />);
    const user = userEvent.setup();
    expect(await screen.findByText(t('schedule.when.daily', { at: '07:00' }))).toBeTruthy();
    await user.selectOptions(screen.getByRole('combobox', { name: t('schedule.form.weekday') }), '3');
    await user.selectOptions(screen.getByRole('combobox', { name: t('sendToMe.view') }), 'v1');
    await user.click(screen.getByRole('button', { name: t('sendToMe.save') }));
    await waitFor(() => expect(server.requests.some((r) => r.method === 'POST')).toBe(true));
    expect(server.requests.find((r) => r.method === 'POST')!.body).toEqual({ frequency: 'weekly', hour: 8, weekday: 3, view: 'v1' });
    expect(await screen.findByText(t('sendToMe.saved'))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('sendToMe.stop') }));
    expect(await screen.findByText(t('sendToMe.stopped'))).toBeTruthy();
    expect(screen.queryByText(t('schedule.when.daily', { at: '07:00' }))).toBeNull();
  });

  it('says so when email is not set up', async () => {
    fakeServer({
      'GET /api/dashboards/sales/subscriptions': () => ({ mail: false, pdf: false, published: true, time_zone: 'Europe/Madrid', can_create: false, deliveries: [] }),
      'GET /api/dashboards/sales/views': () => ({ views: [] }),
    });
    render(<SendToMe name="sales" title="Sales" onClose={() => undefined} />);
    expect(await screen.findByText(t('schedule.noMail'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('sendToMe.save') })).toBeNull();
  });
});
