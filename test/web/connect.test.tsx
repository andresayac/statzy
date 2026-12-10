import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../web/src/i18n';
import { Connect } from '../../web/src/pages/Connect';
import { formatDay } from '../../web/src/ui';
import { fakeServer } from './fake-server';

/** Connecting Claude: a personal token that lasts 90 days unless chosen otherwise, and when each one stops working. */

const team = { id: 'acme/sales', name: 'Sales', organization: 'Acme', role: 'editor' as const };
const later = '2027-03-09T10:00:00Z';
const before = '2026-11-01T10:00:00Z';

describe('connecting Claude', () => {
  it('makes a token that lasts the days chosen, 90 unless chosen otherwise, and says when each one ends', async () => {
    const server = fakeServer({
      'GET /api/tokens': () => ({
        tokens: [
          { prefix: 'pt_aaaaaaa', name: 'Claude Code', created_at: before, last_used_at: null, expires_at: later },
          { prefix: 'pt_bbbbbbb', name: 'Old laptop', created_at: before, last_used_at: null, expires_at: before },
          { prefix: 'pt_ccccccc', name: 'Script', created_at: before, last_used_at: null, expires_at: null },
        ],
      }),
      'POST /api/tokens': () => ({ token: 'pt_new', prefix: 'pt_new', expires_at: later, mcp_url: 'https://dash.acme.com/mcp' }),
    });
    render(<Connect team={team} mcpUrl="https://dash.acme.com/mcp" />);
    expect(await screen.findByText(t('connect.expires', { date: formatDay(later) }))).toBeTruthy();
    expect(screen.getByText(t('connect.expired', { date: formatDay(before) }))).toBeTruthy();
    expect(screen.getByText(t('connect.noExpiry'))).toBeTruthy();
    const expiry = screen.getAllByLabelText(t('connect.expiry'))[0] as HTMLSelectElement;
    expect(expiry.value).toBe('90');
    const user = userEvent.setup({ delay: null });
    await user.selectOptions(expiry, '30');
    await user.click(screen.getByRole('button', { name: t('connect.create') }));
    await waitFor(() => expect(server.to('POST /api/tokens')[0]!.body).toEqual({ name: 'Claude Code', expires_days: 30, scope: 'mcp' }));
    expect(await screen.findByText('pt_new')).toBeTruthy();
  });

  it('offers only the lengths the organization allows, and says its limit', async () => {
    fakeServer({ 'GET /api/tokens': () => ({ max_days: 30, tokens: [] }) });
    render(<Connect team={team} mcpUrl="https://dash.acme.com/mcp" />);
    expect(await screen.findByText(t('connect.expiryLimited', { days: 30 }))).toBeTruthy();
    // 90 days is too long: the longest allowed is chosen, and neither a year nor never is offered; for both kinds of token.
    for (const expiry of screen.getAllByLabelText(t('connect.expiry')) as HTMLSelectElement[]) {
      expect(expiry.value).toBe('30');
      expect([...expiry.options].map((o) => o.value)).toEqual(['30']);
    }
  });

  it('makes a token for scripts and spreadsheets, shown once with a call to try it, and tells the kinds apart', async () => {
    const server = fakeServer({
      'GET /api/tokens': () => ({
        tokens: [
          { prefix: 'pt_aaaaaaa', name: 'Claude Code', created_at: before, last_used_at: null, expires_at: later, scope: 'mcp' },
          { prefix: 'pt_bbbbbbb', name: 'Sheet', created_at: before, last_used_at: null, expires_at: later, scope: 'api' },
        ],
      }),
      'POST /api/tokens': () => ({ token: 'pt_api', prefix: 'pt_api', expires_at: later, scope: 'api', mcp_url: 'https://dash.acme.com/mcp', api_url: 'https://dash.acme.com/api/v1' }),
    });
    render(<Connect team={team} mcpUrl="https://dash.acme.com/mcp" />);
    expect(await screen.findByText('Sheet')).toBeTruthy();
    expect(screen.getAllByText(t('connect.kind.api'))).toHaveLength(1);
    expect(screen.getAllByText(t('connect.kind.mcp'))).toHaveLength(1);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('connect.api.create') }));
    await waitFor(() => expect(server.to('POST /api/tokens')[0]!.body).toEqual({ name: 'Spreadsheet', expires_days: 90, scope: 'api' }));
    expect(await screen.findByText('pt_api')).toBeTruthy();
    expect(screen.getByText('curl -H "Authorization: Bearer pt_api" https://dash.acme.com/api/v1/datasets')).toBeTruthy();
  });
});
