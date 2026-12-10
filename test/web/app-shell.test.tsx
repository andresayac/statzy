import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import type { Me } from '../../web/src/api';
import { api } from '../../web/src/api';
import { App } from '../../web/src/App';
import { t } from '../../web/src/i18n';
import { setQueryData } from '../../web/src/lib/query';
import { Fail, fakeServer } from './fake-server';

/** The app around the pages: who is signed in, where signing in lands, and what it forgets when the session ends. */

const me: Me = {
  user: { name: 'Ana', email: 'ana@acme.com', language: null },
  admin: { installation: false, organizations: [], teams: [] },
  teams: [{ id: 't1', name: 'Sales', organization: 'Acme', role: 'viewer' }],
  active_team: 't1',
  locale: 'en-US',
  mcp_url: 'http://localhost/mcp',
};

/** What the cache holds under a key, read without changing it. */
const cached = (key: string[]) => {
  let seen: unknown;
  setQueryData(key, (old) => {
    seen = old;
    return undefined;
  });
  return seen;
};

afterEach(() => {
  history.replaceState(null, '', '/');
  localStorage.clear();
});

describe('the app', () => {
  it('opens the home page, not a missing page, for a person who signs in at /login', async () => {
    fakeServer({});
    history.replaceState(null, '', '/login');
    render(<App first={Promise.resolve({ me })} />);
    await waitFor(() => expect(location.pathname).toBe('/'));
    // The tabs open on the home page: none is kept for "/login".
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByText(t('notFound.title'))).toBeNull();
    expect(JSON.stringify({ ...localStorage })).not.toContain('/login');
  });

  it('forgets what it read once a call finds the session ended', async () => {
    fakeServer({ 'GET /api/me': () => new Fail(401, 'Sign in.') });
    render(<App first={Promise.resolve({ me })} />);
    await waitFor(() => expect(document.querySelector('.shell, [data-shell], nav')).not.toBeNull());
    setQueryData(['dashboards', 't1', 'mine'], () => ['Ana’s list']);
    expect(cached(['dashboards', 't1', 'mine'])).toEqual(['Ana’s list']);
    await act(async () => {
      await api.me().catch(() => undefined);
    });
    expect(cached(['dashboards', 't1', 'mine'])).toBeUndefined();
  });

  it('forgets the person who signs out from an invitation meant for someone else', async () => {
    let signedIn = true;
    const server = fakeServer({
      'GET /api/invitations/tok-1': () => ({
        email: 'nina@acme.com',
        kind: 'team',
        role: 'viewer',
        team: 'Sales',
        organization: 'Acme',
        invited_by: 'Luis',
        expires_at: '2026-12-20T00:00:00Z',
        status: 'open',
        account_exists: true,
        sso_required: false,
        signed_in_as: signedIn ? 'ana@acme.com' : null,
      }),
      'POST /api/auth/logout': () => {
        signedIn = false;
        return { ok: true };
      },
      'GET /api/auth/options': () => ({ mail: false, locale: 'en-US', sso: null }),
    });
    history.replaceState(null, '', '/invite/tok-1');
    render(<App first={Promise.resolve({ me })} />);
    await screen.findByText(t('invite.wrongAccount', { current: 'ana@acme.com', email: 'nina@acme.com' }));
    setQueryData(['dashboards', 't1', 'mine'], () => ['Ana’s list']);
    await userEvent.setup().click(screen.getByRole('button', { name: t('nav.signOut') }));
    await waitFor(() => expect(server.to('GET /api/invitations/tok-1')).toHaveLength(2));
    expect(cached(['dashboards', 't1', 'mine'])).toBeUndefined();
  });
});
