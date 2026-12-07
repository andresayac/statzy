import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Dashboard, Me } from '../../../web/src/api';
import { t } from '../../../web/src/i18n';
import { DashboardView } from '../../../web/src/pages/DashboardView';
import { DashboardTitle } from '../../../web/src/pages/dashboard/DashboardHeader';
import { StatusStrip } from '../../../web/src/pages/dashboard/StatusStrip';
import { fakeServer } from '../fake-server';
import { dashboard, pageData } from './fixtures';

/**
 * The dashboard page: the state it says the dashboard is in (draft, published,
 * an earlier version, archived), and that it shows what was just published.
 */

const team: Me['teams'][number] = { id: 'demo/spain', name: 'Spain', organization: 'demo', role: 'lead' };
const me: Me = {
  user: { name: 'Ana', email: 'ana@demo.com' },
  admin: { installation: false, organizations: [], teams: [] },
  teams: [team],
  active_team: 'demo/spain',
  locale: 'en-US',
  mcp_url: 'http://localhost/mcp',
};

beforeEach(() => {
  history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const badge = () => document.querySelector('.dash-titles .tag')!.textContent;

describe('DashboardView', () => {
  it('shows the published version right after a first publish, though the address does not change', async () => {
    // A dashboard never published opens at the address of its published version, and shows its draft there.
    history.replaceState(null, '', '/d/sales');
    let shown: Dashboard = dashboard({ published: false, version: { kind: 'draft', number: 2 } });
    const server = fakeServer({
      'GET /api/ai/status': () => ({ enabled: false, used_usd: 0, limit_usd: 10, default_limit: true }),
      'GET /api/dashboards/sales': () => shown,
      'GET /api/dashboards/sales/data': () => pageData(),
      'POST /api/dashboards/sales/publish': () => {
        shown = dashboard({ published: true, published_version: 2, unpublished_changes: false, version: { kind: 'published', number: 2 } });
        return { ok: true };
      },
    });
    render(<DashboardView name="sales" me={me} team={team} theme="light" />);
    await screen.findByRole('heading', { name: 'Sales', level: 1 });
    expect(badge()).toBe(t('dash.version.draft'));
    expect(screen.getByText(t('dash.draftNotice'))).toBeTruthy();

    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('dash.publish') }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: t('dash.publish.confirm') }));
    // What was reviewed is what gets published: the draft on screen, by its number.
    expect(server.to('POST /api/dashboards/sales/publish')[0]!.body).toEqual({ visibility: 'team', version: 2 });
    await waitFor(() => expect(badge()).toBe(t('dash.version.published')));
    expect(location.pathname + location.search).toBe('/d/sales');
    expect(screen.getByText(t('dash.publish.done'))).toBeTruthy();
    expect(screen.queryByText(t('dash.draftNotice'))).toBeNull();
    expect(screen.queryByRole('button', { name: t('dash.publish') })).toBeNull();
  });

  it('opens the newer draft when it moved since it was reviewed, and publishes nothing', async () => {
    history.replaceState(null, '', '/d/sales?version=draft');
    fakeServer({
      'GET /api/ai/status': () => ({ enabled: false, used_usd: 0, limit_usd: 10, default_limit: true }),
      'GET /api/dashboards/sales': () => dashboard(),
      'GET /api/dashboards/sales/data': () => pageData(),
      'POST /api/dashboards/sales/publish': () => Response.json({ error: 'The draft moved: review version 3 first.', code: 'dashboard.stale' }, { status: 409 }),
    });
    render(<DashboardView name="sales" me={me} team={team} theme="light" />);
    await screen.findByRole('heading', { name: 'Sales', level: 1 });
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('dash.publish') }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('dash.publish.confirm') }));
    await screen.findByText('The draft moved: review version 3 first.');
    expect(badge()).toBe(t('dash.version.draft'));
  });

  it('lets the page change data for a member who may, on the version on screen, and reads the data again', async () => {
    history.replaceState(null, '', '/d/sales');
    const edits = { schedules: { table: 'schedules', key: ['ext'], columns: ['starts'], label: 'Schedules' } };
    let mayChange = true;
    const server = fakeServer({
      'GET /api/ai/status': () => ({ enabled: false, used_usd: 0, limit_usd: 10, default_limit: true }),
      'GET /api/dashboards/sales': () =>
        dashboard({ published: true, published_version: 2, unpublished_changes: false, version: { kind: 'published', number: 2 }, can_change_data: mayChange, doc: { edits } }),
      'GET /api/dashboards/sales/data': () => pageData(),
      'POST /api/dashboards/sales/edits/schedules': () => ({ table: 'schedules', inserted: false, rows: 2 }),
    });
    const view = render(<DashboardView name="sales" me={me} team={team} theme="light" />);
    await screen.findByRole('heading', { name: 'Sales', level: 1 });
    await waitFor(() => expect(server.to('GET /api/dashboards/sales/data')).toHaveLength(1));
    const frame = view.container.querySelector('iframe')!.contentWindow!;
    const toFrame = vi.spyOn(frame, 'postMessage').mockImplementation(() => undefined);
    const fromFrame = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: frame }));
    fromFrame({ type: 'ready' });
    // The frame learns what may change, without the table behind it.
    await waitFor(() => expect(toFrame.mock.calls.map((c) => c[0] as Record<string, unknown>).find((m) => m['type'] === 'render')).toMatchObject({ edits: { schedules: { key: ['ext'], columns: ['starts'] } } }));
    const render0 = toFrame.mock.calls.map((c) => c[0] as Record<string, unknown>).find((m) => m['type'] === 'render')!;
    expect(render0['edits']).toEqual({ schedules: { key: ['ext'], columns: ['starts'] } });

    fromFrame({ type: 'data-edit', id: 1, name: 'schedules', key: { ext: 1001 }, values: { starts: '08:30' } });
    await waitFor(() => expect(toFrame.mock.calls.map((c) => c[0])).toContainEqual({ type: 'data-edit-done', id: 1, ok: true }));
    expect(server.to('POST /api/dashboards/sales/edits/schedules').map((r) => r.body)).toEqual([{ version: 'published', key: { ext: 1001 }, values: { starts: '08:30' } }]);
    // Every block shows the change: the page's data is read again.
    await waitFor(() => expect(server.to('GET /api/dashboards/sales/data')).toHaveLength(2));
    view.unmount();

    // A viewer gets no edits, and the page cannot change anything.
    mayChange = false;
    const viewer = render(<DashboardView name="sales" me={me} team={team} theme="light" />);
    await screen.findByRole('heading', { name: 'Sales', level: 1 });
    const frame2 = viewer.container.querySelector('iframe')!.contentWindow!;
    const toFrame2 = vi.spyOn(frame2, 'postMessage').mockImplementation(() => undefined);
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'ready' }, source: frame2 }));
    await waitFor(() => expect(toFrame2.mock.calls.map((c) => c[0] as Record<string, unknown>).some((m) => m['type'] === 'render')).toBe(true));
    expect(toFrame2.mock.calls.map((c) => c[0] as Record<string, unknown>).find((m) => m['type'] === 'render')!['edits']).toBeUndefined();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'data-edit', id: 2, name: 'schedules', key: { ext: 1 }, values: { starts: 'x' } }, source: frame2 }));
    await waitFor(() => expect(toFrame2.mock.calls.map((c) => c[0])).toContainEqual({ type: 'data-edit-done', id: 2, ok: false, error: t('dash.dataEditRefused') }));
    expect(server.to('POST /api/dashboards/sales/edits/schedules')).toHaveLength(1);
  });

  it('sets the filters and opens the tab a click in the page asks for, only those the page has', async () => {
    history.replaceState(null, '', '/d/sales');
    fakeServer({
      'GET /api/ai/status': () => ({ enabled: false, used_usd: 0, limit_usd: 10, default_limit: true }),
      'GET /api/dashboards/sales': () =>
        dashboard({
          published: true,
          published_version: 2,
          unpublished_changes: false,
          version: { kind: 'published', number: 2 },
          doc: {
            tabs: [
              { id: 'all', label: 'All' },
              { id: 'person', label: 'Person' },
            ],
            filters: [
              { name: 'period', type: 'date_range', default: 'last_7_days' },
              { name: 'person', type: 'list', options: { data: 'totals', column: 'sales' } },
              { name: 'q', type: 'search' },
            ],
            html: '<section data-block="totals" data-tab="all"><h2>Totals</h2></section>',
          },
        }),
      'GET /api/dashboards/sales/data': () => pageData(),
    });
    const view = render(<DashboardView name="sales" me={me} team={team} theme="light" />);
    await screen.findByRole('heading', { name: 'Sales', level: 1 });
    const frame = view.container.querySelector('iframe')!.contentWindow!;
    window.dispatchEvent(
      new MessageEvent('message', { data: { type: 'filter', values: { person: '1001', q: 'Ana', period: '2026-12-01', other: 'x' }, tab: 'person' }, source: frame }),
    );
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Person' }).getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(new URLSearchParams(location.search).get('tab')).toBe('person'));
    const query = new URLSearchParams(location.search);
    expect(query.getAll('person')).toEqual(['1001']);
    expect(query.get('q')).toBe('Ana');
    expect([query.get('period'), query.get('period.from'), query.get('period.to')]).toEqual(['custom', '2026-12-01', '2026-12-01']);
    expect(query.has('other')).toBe(false);
    expect(screen.getByRole('tab', { name: 'Person' }).getAttribute('aria-selected')).toBe('true');
    // A tab the page does not have opens nothing.
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'filter', values: {}, tab: 'nowhere' }, source: frame }));
    expect(new URLSearchParams(location.search).get('tab')).toBe('person');
  });

  it('says when there is no such dashboard', async () => {
    history.replaceState(null, '', '/d/nope');
    fakeServer({
      'GET /api/ai/status': () => ({ enabled: false, used_usd: 0, limit_usd: 10, default_limit: true }),
      'GET /api/dashboards/nope': () => Response.json({ error: 'Not found' }, { status: 404 }),
    });
    render(<DashboardView name="nope" me={me} team={team} theme="light" />);
    await screen.findByText(t('dash.notFound'));
  });
});

describe('the state of a dashboard', () => {
  const states: [string, Dashboard, string][] = [
    ['a draft never published', dashboard({ published: false }), t('dash.version.draft')],
    ['a draft with changes not yet published', dashboard({ published: true }), t('dash.unpublished')],
    ['the published version', dashboard({ published: true, version: { kind: 'published', number: 2 } }), t('dash.version.published')],
    ['an earlier version', dashboard({ version: { kind: 'history', number: 1 } }), t('hist.version', { n: 1 })],
    ['an archived dashboard', dashboard({ archived: true, published: true, version: { kind: 'published', number: 2 } }), t('home.card.archived')],
  ];

  it.each(states)('names %s', (_what, dash, tag) => {
    render(<DashboardTitle dash={dash} copied={false} />);
    expect(badge()).toBe(tag);
  });

  it('says one thing at a time in the status line, the most important first', () => {
    const noop = () => undefined;
    const handlers = {
      onRestoreArchived: noop,
      onDelete: noop,
      onRestoreVersion: noop,
      onToDraft: noop,
      onStopSelecting: noop,
      onDismissNotice: noop,
      onShowAssumptions: noop,
    };
    const strip = (dash: Dashboard, more: Partial<Parameters<typeof StatusStrip>[0]> = {}) => {
      const view = render(<StatusStrip dash={dash} editing={false} editStatus={null} selecting={false} notice="" assumptions={0} busy={false} {...handlers} {...more} />);
      const text = view.container.textContent;
      view.unmount();
      return text;
    };
    const editing = strip(dashboard(), { editing: true, selecting: true, notice: 'Published.', editStatus: { kind: 'error', text: 'Could not save' } });
    expect(editing).toContain(t('edit.notice'));
    expect(editing).toContain('Could not save');
    expect(strip(dashboard(), { selecting: true, notice: 'Published.' })).toContain(t('sel.modeNotice'));
    expect(strip(dashboard(), { notice: 'Published.' })).toContain('Published.');
    expect(strip(dashboard(), { assumptions: 2 })).toContain(t('dash.assumptions', { n: 2 }));
    expect(strip(dashboard({ version: { kind: 'published', number: 2 } }))).toBe('');
    expect(strip(dashboard({ archived: true, archived_by: 'Eva', can_delete: false }), { editing: true })).not.toContain(t('dash.delete'));
    expect(strip(dashboard({ version: { kind: 'history', number: 1 } }), { editing: true })).toContain(t('hist.restore'));
  });
});
