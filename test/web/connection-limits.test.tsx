import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TeamAdmin } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { ConnectionCard } from '../../web/src/pages/AdminTeam';
import { NewConnection } from '../../web/src/pages/NewConnection';
import { fakeServer } from './fake-server';

/** A connection's limits: time and rows per query and how many of its queries run at once, set when it is added and changed later. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const replica: TeamAdmin['connections'][number] = {
  name: 'replica',
  kind: 'clickhouse',
  url: 'http://10.0.0.5:8123',
  username: 'reader',
  databases: ['sales'],
  timeout_s: 60,
  max_rows: 10000,
  max_concurrent: 4,
  datasets: 3,
  health: { status: 'ok', last_ok_at: null, last_error_at: null, last_error: null, queries_24h: 0, errors_24h: 0, median_ms_24h: null },
  access: [],
  agent: null,
};

describe('a connection’s limits', () => {
  it('says them, and changes them, queries at once included', async () => {
    const server = fakeServer({ 'PATCH /api/admin/teams/acme/sales/connections/replica': () => ({ ok: true, extra: [] }) });
    const reload = vi.fn(async () => {});
    const setNotice = vi.fn();
    render(<ConnectionCard team="acme/sales" conn={replica} areas={[]} agents={[]} reload={reload} setNotice={setNotice} />);
    expect(screen.getByText(new RegExp(t('team.conn.limits', { timeout: 60, rows: (10000).toLocaleString('en'), atOnce: 4 })))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('team.conn.editLimits') }));
    const atOnce = screen.getByLabelText(t('team.conn.atOnce')) as HTMLInputElement;
    expect(atOnce.value).toBe('4');
    expect(atOnce.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(atOnce.getAttribute('aria-describedby')!)!.textContent).toBe(t('team.conn.atOnceHint'));
    await user.clear(atOnce);
    await user.type(atOnce, '8');
    await user.click(screen.getByRole('button', { name: t('common.save') }));
    await waitFor(() => expect(server.to('PATCH /api/admin/teams/acme/sales/connections/replica')).toHaveLength(1));
    expect(server.to('PATCH /api/admin/teams/acme/sales/connections/replica')[0]!.body).toEqual({ timeout_s: 60, max_rows: 10000, max_concurrent: 8 });
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(setNotice).toHaveBeenCalledWith({ text: t('team.conn.saved'), warn: false });
    expect(screen.queryByLabelText(t('team.conn.atOnce'))).toBeNull();
  });

  it('asks how many at once when a connection is added, four unless changed', async () => {
    const server = fakeServer({
      'POST /api/admin/teams/acme/sales/connections/check': () => ({ databases: ['sales'] }),
      'POST /api/admin/teams/acme/sales/connections': () => ({ ok: true, extra: [] }),
    });
    const onDone = vi.fn();
    render(<NewConnection team="acme/sales" onDone={onDone} onCancel={vi.fn()} />);
    const user = userEvent.setup({ delay: null });
    await user.type(screen.getByLabelText(t('team.conn.name')), 'replica');
    await user.type(screen.getByLabelText(new RegExp(`^${t('team.conn.url')}`)), 'http://10.0.0.5:8123');
    await user.type(screen.getByLabelText(t('team.conn.user')), 'reader');
    await user.type(screen.getByLabelText(t('team.conn.password')), 'secret');
    await user.click(screen.getByRole('button', { name: t('team.conn.check') }));
    await user.click(await screen.findByLabelText('sales'));
    expect((screen.getByLabelText(t('team.conn.atOnce')) as HTMLInputElement).value).toBe('4');
    await user.click(screen.getByRole('button', { name: t('team.conn.save') }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(server.to('POST /api/admin/teams/acme/sales/connections')[0]!.body).toMatchObject({ timeout_s: 60, max_rows: 10000, max_concurrent: 4 });
  });
});
