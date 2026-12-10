import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../web/src/i18n';
import { Channels } from '../../web/src/pages/AdminChannels';
import { fakeServer } from './fake-server';

/** A team's channels outside the platform, for its leads. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a team’s channels', () => {
  it('say when the organization does not allow them, and offer no form', async () => {
    fakeServer({ 'GET /api/admin/teams/demo/spain/channels': () => ({ allowed: false, channels: [] }) });
    render(<Channels team="demo/spain" />);
    expect(await screen.findByText(t('channels.notAllowed'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('channels.add') })).toBeNull();
  });

  it('add a webhook, show its signing key once, and test a channel', async () => {
    let channels: unknown[] = [];
    const server = fakeServer({
      'GET /api/admin/teams/demo/spain/channels': () => ({ allowed: true, channels }),
      'POST /api/admin/teams/demo/spain/channels': () => {
        channels = [{ id: 'c1', name: 'Automation', kind: 'webhook', host: 'hooks.example.com', created_by: 'Ana', last_ok_at: null, last_error: null }];
        return { id: 'c1', name: 'Automation', kind: 'webhook', host: 'hooks.example.com', signing_key: 'k'.repeat(43) };
      },
      'POST /api/admin/teams/demo/spain/channels/c1/test': () => ({ ok: false, error: 'answered 404' }),
    });
    render(<Channels team="demo/spain" />);
    const user = userEvent.setup();
    await user.type(await screen.findByRole('textbox', { name: t('channels.col.name') }), 'Automation');
    await user.selectOptions(screen.getByRole('combobox', { name: t('channels.kind') }), 'webhook');
    await user.type(screen.getByRole('textbox', { name: t('channels.url') }), 'https://hooks.example.com/statzy');
    await user.click(screen.getByRole('button', { name: t('channels.add') }));
    expect(await screen.findByText('k'.repeat(43))).toBeTruthy();
    expect(server.requests.find((r) => r.method === 'POST')!.body).toEqual({ name: 'Automation', kind: 'webhook', url: 'https://hooks.example.com/statzy' });
    expect(screen.getByText(`${t('channels.kind.webhook')} · hooks.example.com`)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('channels.test') }));
    await waitFor(() => expect(screen.getByText(t('channels.testFailed', { error: 'answered 404' }))).toBeTruthy());
  });
});
