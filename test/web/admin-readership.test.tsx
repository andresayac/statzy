import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DashboardReadership } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { Readership } from '../../web/src/pages/AdminReadership';
import { fakeServer } from './fake-server';

/** Who reads what, for a team's leads: what is read, what nobody opens, and archiving several at once. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const board = (over: Partial<DashboardReadership>): DashboardReadership => ({
  name: 'x',
  title: 'X',
  owner: 'Marta',
  published: true,
  archived: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  opens: 0,
  readers: 0,
  link_opens: 0,
  last_opened_at: null,
  deliveries: 0,
  ...over,
});

describe('a team’s usage', () => {
  it('shows what is read and what nobody opens, and archives several at once', async () => {
    let archived: string[] = [];
    const usage = (days: number) => ({
      days,
      names: false,
      dashboards: [
        board({ name: 'sales', title: 'Sales', opens: 12, readers: 4, link_opens: 2, last_opened_at: '2026-12-09T10:00:00Z', deliveries: 1 }),
        board({ name: 'old', title: 'Old report' }),
        board({ name: 'idea', title: 'An idea', published: false, updated_at: '2026-01-02T00:00:00Z' }),
        board({ name: 'gone', title: 'Gone', archived: true }),
      ].filter((d) => !archived.includes(d.name)),
      unread_datasets: [{ name: 'leftover', description: 'An old one.' }],
      absent_members: [{ email: 'luis@demo.com', name: 'Luis', role: 'viewer', signed_in_at: null }],
    });
    const server = fakeServer({
      'GET /api/admin/teams/demo/spain/usage': (req) => usage(Number(req.query.get('days'))),
      'POST /api/admin/teams/demo/spain/dashboards/old/archive': () => {
        archived = [...archived, 'old'];
        return { name: 'old' };
      },
      'POST /api/admin/teams/demo/spain/dashboards/idea/archive': () => {
        archived = [...archived, 'idea'];
        return { name: 'idea' };
      },
    });
    const user = userEvent.setup();
    render(<Readership team="demo/spain" />);
    const table = await screen.findByRole('table', { name: t('usage.dashboards') });
    // The archived one is not listed; the others with their counts.
    expect(within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1]!.querySelector('.lt-title')!.textContent)).toEqual(['Sales', 'Old report', 'An idea']);
    expect(screen.getByText(t('usage.namesOff'))).toBeTruthy();
    expect(screen.getByText('leftover')).toBeTruthy();
    expect(screen.getByText(t('usage.members.never'))).toBeTruthy();

    // What was picked goes with the rows in view: another filter lets it go.
    await user.click(screen.getByLabelText(t('usage.select', { title: 'Sales' })));
    expect(screen.getByRole('button', { name: t('usage.archive.one', { n: 1 }) })).toBeTruthy();
    // Nobody opened two of them in the period: chosen and archived together.
    await user.selectOptions(screen.getByLabelText(t('usage.filter')), 'unread');
    expect(screen.queryByRole('button', { name: t('usage.archive.one', { n: 1 }) })).toBeNull();
    expect(screen.queryByText('Sales')).toBeNull();
    await user.click(screen.getByLabelText(t('usage.selectShown')));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: t('usage.archive.other', { n: 2 }) }));
    expect(await screen.findByText(t('usage.archived.other', { n: 2 }))).toBeTruthy();
    expect(server.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual(['/api/admin/teams/demo/spain/dashboards/old/archive', '/api/admin/teams/demo/spain/dashboards/idea/archive']);
    await waitFor(() => expect(screen.getByText(t('usage.none'))).toBeTruthy());

    // Another period asks again.
    await user.selectOptions(screen.getByLabelText(t('usage.period')), '90');
    await waitFor(() => expect(server.requests.some((r) => r.query.get('days') === '90')).toBe(true));
  });
});
