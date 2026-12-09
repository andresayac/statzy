import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OpenSession } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { SessionsSection } from '../../web/src/pages/SessionsSection';
import { fakeServer } from './fake-server';

/** The person's open sessions on the Security page: what each is, and ending one or every other. */

afterEach(() => {
  vi.restoreAllMocks();
});

const session = (over: Partial<OpenSession>): OpenSession => ({
  id: '00000000-0000-0000-0000-000000000001',
  current: false,
  device: 'Firefox · Linux',
  address: '203.0.113.7',
  created_at: '2026-12-01T09:00:00Z',
  last_seen_at: new Date().toISOString(),
  ...over,
});

describe('open sessions', () => {
  it('shows each browser, this one marked and kept, and ends another or every other after asking', async () => {
    let list = [
      session({ id: 'a0000000-0000-0000-0000-000000000000', current: true, device: 'Chrome · Windows', address: null }),
      session({ id: 'b0000000-0000-0000-0000-000000000000' }),
      session({ id: 'c0000000-0000-0000-0000-000000000000', device: '' }),
    ];
    const server = fakeServer({
      'GET /api/me/sessions': () => ({ sessions: list }),
      'DELETE /api/me/sessions/b0000000-0000-0000-0000-000000000000': () => {
        list = list.filter((s) => !s.id.startsWith('b'));
        return { ended: 1 };
      },
      'DELETE /api/me/sessions/others': () => {
        list = list.filter((s) => s.current);
        return { ended: 1 };
      },
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<SessionsSection />);
    expect(await screen.findByText('Chrome · Windows')).toBeTruthy();
    expect(screen.getByText(t('sessions.current'))).toBeTruthy();
    expect(screen.getByText(t('sessions.unknownDevice'))).toBeTruthy();
    expect(screen.getAllByText(/203\.0\.113\.7/)).toHaveLength(2);
    // This one has no button: it ends by signing out.
    expect(screen.getAllByRole('button', { name: t('sessions.end') })).toHaveLength(2);

    const user = userEvent.setup({ delay: null });
    await user.click(screen.getAllByRole('button', { name: t('sessions.end') })[0]!);
    await waitFor(() => expect(server.to('DELETE /api/me/sessions/b0000000-0000-0000-0000-000000000000')).toHaveLength(1));
    expect(await screen.findByText(t('sessions.ended.one'))).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: t('sessions.endOthers') }));
    expect(confirm).toHaveBeenCalledWith(t('sessions.confirmOthers'));
    await waitFor(() => expect(server.to('DELETE /api/me/sessions/others')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: t('sessions.endOthers') })).toBeNull());
  });
});
