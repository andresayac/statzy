import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../../web/src/i18n';
import { ViewsMenu } from '../../../web/src/pages/dashboard/ViewsMenu';
import { fakeServer } from '../fake-server';

/** Saved views beside a dashboard's filters. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const VIEWS = [
  { id: 'v1', name: 'North', query: 'region=North&tab=detail', mine: true, shared: false, is_default: true, owner: 'Luis' },
  { id: 'v2', name: 'Team view', query: 'period=last_7_days', mine: false, shared: true, is_default: false, owner: 'Ana' },
];

describe('the views menu', () => {
  it('opens a dashboard with the person’s default view when its address names no filter', async () => {
    fakeServer({ 'GET /api/dashboards/sales/views': () => ({ views: VIEWS }) });
    const onApply = vi.fn();
    render(<ViewsMenu name="sales" current="" canShare={false} pristine onApply={onApply} />);
    await waitFor(() => expect(onApply).toHaveBeenCalledWith({ values: { region: 'North' }, tab: 'detail' }));
  });

  it('does not, when the address names filters; applies a view on a click, and saves the filters on screen', async () => {
    const server = fakeServer({ 'GET /api/dashboards/sales/views': () => ({ views: VIEWS }), 'POST /api/dashboards/sales/views': () => ({ id: 'v3' }) });
    const onApply = vi.fn();
    render(<ViewsMenu name="sales" current="region=South" canShare={false} pristine={false} onApply={onApply} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: t('views.button') }));
    await user.click(await screen.findByRole('button', { name: /Team view/ }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith({ values: { period: 'last_7_days' }, tab: null });

    await user.click(screen.getByRole('button', { name: t('views.button') }));
    // A reader saves their own views, without sharing them.
    expect(screen.queryByText(t('views.shareWithAll'))).toBeNull();
    await user.type(screen.getByRole('textbox', { name: t('views.saveAs') }), 'South');
    await user.click(screen.getByRole('checkbox', { name: t('views.openByDefault') }));
    await user.click(screen.getByRole('button', { name: t('views.save') }));
    await waitFor(() => expect(server.requests.some((r) => r.method === 'POST')).toBe(true));
    expect(server.requests.find((r) => r.method === 'POST')!.body).toEqual({ name: 'South', query: 'region=South', default: true });
  });
});
