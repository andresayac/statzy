import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Bell, notificationText } from '../../web/src/Bell';
import { t } from '../../web/src/i18n';
import { formatDay } from '../../web/src/ui';
import { fakeServer } from './fake-server';

/** The bell in the top bar: its count, its notifications by day, each leading where it happened. */

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const now = new Date().toISOString();
const items = [
  { id: '00000000-0000-0000-0000-000000000001', kind: 'comment.mention', subject: { href: '/d/sales?comments=t1', who: 'Ana', title: 'Sales', block: 'Summary' }, created_at: now, read: false, team: 'demo/spain' },
  { id: '00000000-0000-0000-0000-000000000002', kind: 'dataset.late', subject: { href: '/data/dataset/orders', dataset: 'orders', newest: '2026-12-01' }, created_at: '2026-11-20T10:00:00Z', read: true, team: 'demo/spain' },
];

describe('the bell', () => {
  it('counts what is unread, lists it by day in the person’s words, and leads where it happened', async () => {
    const server = fakeServer({
      'GET /api/notifications': () => ({ items, unread: 1 }),
      'POST /api/notifications/read': () => ({ unread: 0 }),
    });
    render(<Bell unread={1} activeTeam="demo/spain" />);
    const button = screen.getByRole('button', { name: t('notif.titleUnread', { n: 1 }) });
    expect(button.textContent).toContain('1');
    const user = userEvent.setup({ delay: null });
    await user.click(button);
    const panel = await screen.findByRole('dialog');
    expect(await within(panel).findByText(t('notif.comment.mention', { who: 'Ana', title: 'Sales' }))).toBeTruthy();
    expect(within(panel).getByText(t('notif.dataset.late', { dataset: 'orders', newest: formatDay('2026-12-01') }))).toBeTruthy();
    expect(within(panel).getByText(t('notif.today'))).toBeTruthy();
    await user.click(within(panel).getByText(t('notif.comment.mention', { who: 'Ana', title: 'Sales' })));
    await waitFor(() => expect(server.to('POST /api/notifications/read')[0]!.body).toEqual({ ids: ['00000000-0000-0000-0000-000000000001'] }));
    expect(window.location.pathname + window.location.search).toBe('/d/sales?comments=t1');
    await waitFor(() => expect(screen.getByRole('button', { name: t('notif.title') })).toBeTruthy());
  });

  it('marks all read, and turns a kind off', async () => {
    const server = fakeServer({
      'GET /api/notifications': () => ({ items, unread: 1 }),
      'POST /api/notifications/read': () => ({ unread: 0 }),
      'GET /api/notifications/prefs': () => ({ kinds: [{ kind: 'comment.mention', in_app: true }, { kind: 'dataset.late', in_app: true }] }),
      'PUT /api/notifications/prefs': () => ({ kinds: [{ kind: 'comment.mention', in_app: true }, { kind: 'dataset.late', in_app: false }] }),
    });
    render(<Bell unread={1} activeTeam="demo/spain" />);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('notif.titleUnread', { n: 1 }) }));
    await user.click(await screen.findByRole('button', { name: t('notif.readAll') }));
    await waitFor(() => expect(server.to('POST /api/notifications/read')[0]!.body).toEqual({ all: true }));
    await user.click(screen.getByRole('button', { name: t('notif.choose') }));
    const late = await screen.findByRole('switch', { name: t('notif.kind.dataset.late') });
    await user.click(late);
    await waitFor(() => expect(server.to('PUT /api/notifications/prefs')[0]!.body).toEqual({ kind: 'dataset.late', in_app: false }));
  });

  it('turns the emails of comments off apart from the bell', async () => {
    const server = fakeServer({
      'GET /api/notifications': () => ({ items: [], unread: 0 }),
      'GET /api/notifications/prefs': () => ({ kinds: [{ kind: 'comment.mention', in_app: true, email: true }, { kind: 'dataset.late', in_app: true }] }),
      'PUT /api/notifications/prefs': () => ({ kinds: [{ kind: 'comment.mention', in_app: true, email: false }, { kind: 'dataset.late', in_app: true }] }),
    });
    render(<Bell unread={0} activeTeam="demo/spain" />);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('notif.title') }));
    await user.click(await screen.findByRole('button', { name: t('notif.choose') }));
    // Only the kinds that come by email have the second switch.
    const email = await screen.findAllByRole('switch', { name: t('notif.byEmail') });
    expect(email).toHaveLength(1);
    await user.click(email[0]!);
    await waitFor(() => expect(server.to('PUT /api/notifications/prefs')[0]!.body).toEqual({ kind: 'comment.mention', email: false }));
    await waitFor(() => expect((screen.getByRole('switch', { name: t('notif.byEmail') }) as HTMLInputElement).getAttribute('aria-checked')).toBe('false'));
  });

  it('words a schedule that stopped by what it is', () => {
    expect(notificationText({ kind: 'schedule.paused', subject: { href: '/x', what: 'delivery', title: 'Sales' } })).toBe(t('notif.schedule.paused', { what: t('notif.what.delivery'), title: 'Sales' }));
  });
});
