import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuditFilters, AuditPage } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { AuditLog } from '../../web/src/pages/AdminAudit';
import { AuditSinkSetting } from '../../web/src/pages/AdminAuditSink';
import { fakeServer } from './fake-server';

/** The activity log narrowed by kind, person and days, taken out as CSV with the same filters; and sent elsewhere. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const entry = { id: 1, at: '2026-12-10T10:00:00Z', action: 'member.add', target: 'marta@demo.com', details: {}, actor: { name: 'Ana', email: 'ana@demo.com' }, team: null };

describe('the activity log', () => {
  it('is narrowed by kind, person and days, and downloads with the same filters', async () => {
    const asked: (AuditFilters | undefined)[] = [];
    const load = vi.fn(async (_before?: number, filters?: AuditFilters): Promise<AuditPage> => {
      asked.push(filters);
      return { entries: filters?.actor ? [] : [entry], more: false };
    });
    const csv = vi.fn((filters: AuditFilters) => `/api/admin/orgs/demo/audit.csv?actor=${filters.actor ?? ''}`);
    // The file is fetched (as the team the window shows) and saved from memory, under the name the server gives.
    let answer = () => new Response('at,action', { headers: { 'content-disposition': 'attachment; filename="activity-2026-12.csv"' } });
    const fetched = vi.fn(async (_url: string) => answer());
    vi.stubGlobal('fetch', fetched);
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:audit', revokeObjectURL: () => undefined }));
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    const user = userEvent.setup();
    render(<AuditLog load={load} csv={csv} showTeam />);
    expect(await screen.findByText('marta@demo.com')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText(t('audit.filter.kind')), 'people');
    await user.type(screen.getByLabelText(t('audit.filter.person')), 'luis@demo.com');
    await user.type(screen.getByLabelText(t('audit.filter.from')), '2026-12-01');
    await user.click(screen.getByRole('button', { name: t('audit.filter.apply') }));
    await waitFor(() => expect(screen.getByText(t('audit.noneFiltered'))).toBeTruthy());
    expect(asked.at(-1)).toEqual({ action: expect.stringContaining('member.'), actor: 'luis@demo.com', from: '2026-12-01' });
    await user.click(screen.getByRole('button', { name: t('audit.download') }));
    expect(csv).toHaveBeenLastCalledWith(asked.at(-1));
    await waitFor(() => expect(saved).toEqual(['activity-2026-12.csv']));
    expect(fetched.mock.calls.map(([url]) => url)).toEqual(['/api/admin/orgs/demo/audit.csv?actor=luis@demo.com']);
    // A refusal is said, not saved as the file.
    answer = () => Response.json({ error: 'Only the organization’s administrators read its activity.' }, { status: 403 });
    await user.click(screen.getByRole('button', { name: t('audit.download') }));
    expect(await screen.findByText('Only the organization’s administrators read its activity.')).toBeTruthy();
    expect(saved).toEqual(['activity-2026-12.csv']);
    // Cleared: everything again.
    await user.click(screen.getByRole('button', { name: t('audit.filter.clear') }));
    expect(await screen.findByText('marta@demo.com')).toBeTruthy();
  });

  it('is sent to a receiver: its key shown once, then how far it got', async () => {
    let sink: unknown = null;
    const server = fakeServer({
      'GET /api/admin/orgs/demo/audit-sink': () => ({ sink }),
      'PUT /api/admin/orgs/demo/audit-sink': () => {
        sink = { host: 'logs.example.com', created_at: '2026-12-10T10:00:00Z', last_ok_at: null, last_error: null, waiting: 12 };
        return { host: 'logs.example.com', signing_key: 'k-123' };
      },
    });
    const user = userEvent.setup();
    render(<AuditSinkSetting org="demo" />);
    await user.type(await screen.findByLabelText(t('auditSink.url')), 'https://logs.example.com/in');
    await user.click(screen.getByRole('button', { name: t('auditSink.set') }));
    expect(await screen.findByText('k-123')).toBeTruthy();
    expect(await screen.findByText(t('auditSink.to', { host: 'logs.example.com' }))).toBeTruthy();
    expect(screen.getByText(t('auditSink.waiting', { n: '12' }))).toBeTruthy();
    expect(server.requests.find((r) => r.method === 'PUT')?.body).toEqual({ url: 'https://logs.example.com/in' });
  });
});
