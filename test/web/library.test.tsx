import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api, type DashboardSummary, type GettingStartedStatus, type Me } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { GettingStarted } from '../../web/src/pages/GettingStarted';
import { Home } from '../../web/src/pages/Home';
import { dashboard } from './dashboard/fixtures';
import { fakeServer } from './fake-server';

/*
 * The library: whose dashboards (the tabs) and in what state (a filter beside them) are asked apart, a state
 * shows only where it asks for something, and the getting-started steps step aside once the team has dashboards.
 */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
});

const summary = (over: Partial<DashboardSummary>) => ({ ...dashboard(), ...over }) as DashboardSummary;
const mineDraft = summary({ name: 'returns', title: 'Returns', mine: true, published: false });
const minePublished = summary({ name: 'margin', title: 'Margin', mine: true, published: true, unpublished_changes: false });
const hersChanged = summary({ name: 'campaign', title: 'Campaign', mine: false, owner: 'Ana', published: true, unpublished_changes: true });
const archived = summary({ name: 'stock', title: 'Stock', mine: true, published: true, unpublished_changes: false, archived: true });

const team = { id: 'demo/sales', name: 'Sales', role: 'lead' } as unknown as Me['teams'][number];
const names = () => Array.from(document.querySelectorAll('.lib-row .lib-name span')).map((s) => s.textContent);

function library() {
  fakeServer({
    'GET /api/ai/status': () => ({ enabled: false, used_usd: 0, limit_usd: 0, default_limit: true }),
    'GET /api/getting-started': () => ({ team: 'demo/sales', organization: 'demo', connection: true, ai: true, dashboard: true, can_connect: true, can_set_ai: true, can_import: true }),
    'GET /api/team-shares': () => ({ shares: [] }),
    'GET /api/dashboards': (req) => {
      const scope = req.query.get('scope');
      const live = [mineDraft, minePublished, hersChanged];
      return { dashboards: scope === 'mine' ? [mineDraft, minePublished] : scope === 'team' ? [minePublished, hersChanged] : scope === 'archived' ? [archived] : scope === 'shared' ? [] : live };
    },
  });
}

describe('the library', () => {
  it('has tabs for whose, with a state filter beside them, and says a state only where it asks for something', async () => {
    library();
    render(<Home team={team} />);
    const user = userEvent.setup({ delay: null });
    await waitFor(() => expect(names()).toEqual(['Returns', 'Margin', 'Campaign']));
    // Nothing shared and no templates: those tabs stay out of the way.
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([`${t('home.tab.all')}3`, `${t('home.tab.mine')}2`]);
    // Published as it is says nothing; a draft and changes not published do.
    expect(screen.getByText(t('home.card.draft'))).toBeTruthy();
    expect(screen.getByText(t('home.card.changes'))).toBeTruthy();
    expect(screen.queryByText(/^Published$/)).toBeNull();
    await user.click(screen.getByRole('tab', { name: new RegExp(t('home.tab.mine')) }));
    await user.selectOptions(screen.getByRole('combobox', { name: t('home.state') }), 'drafts');
    expect(names()).toEqual(['Returns']);
    expect(window.location.search).toBe('?scope=mine&state=drafts');
    await user.selectOptions(screen.getByRole('combobox', { name: t('home.state') }), 'archived');
    expect(names()).toEqual(['Stock']);
  });

  it('stars a dashboard: it shows under Favourites, kept with the account', async () => {
    const server = fakeServer({
      'GET /api/ai/status': () => ({ enabled: false, used_usd: 0, limit_usd: 0, default_limit: true }),
      'GET /api/getting-started': () => ({ team: 'demo/sales', organization: 'demo', connection: true, ai: true, dashboard: true, can_connect: true, can_set_ai: true, can_import: true }),
      'GET /api/team-shares': () => ({ shares: [] }),
      'GET /api/dashboards': (req) => ({ dashboards: req.query.get('scope') === 'archived' ? [] : [mineDraft, minePublished] }),
      'PUT /api/dashboards/margin/favourite': () => ({ favourite: true }),
    });
    render(<Home team={team} />);
    const user = userEvent.setup({ delay: null });
    await waitFor(() => expect(names()).toEqual(['Returns', 'Margin']));
    // No favourites yet: the tab stays out of the way.
    expect(screen.queryByRole('tab', { name: new RegExp(t('home.tab.favourites')) })).toBeNull();
    await user.click(screen.getByRole('button', { name: t('fav.add', { title: 'Margin' }) }));
    expect(server.requests.some((r) => r.method === 'PUT' && r.path === '/api/dashboards/margin/favourite')).toBe(true);
    await user.click(await screen.findByRole('tab', { name: new RegExp(t('home.tab.favourites')) }));
    expect(names()).toEqual(['Margin']);
    expect(screen.getByRole('button', { name: t('fav.remove', { title: 'Margin' }) }).getAttribute('aria-pressed')).toBe('true');
  });

  it('takes in at once a dashboard archived elsewhere in the app, without being opened again', async () => {
    let gone = false;
    const server = fakeServer({
      'GET /api/ai/status': () => ({ enabled: false, used_usd: 0, limit_usd: 0, default_limit: true }),
      'GET /api/getting-started': () => ({ team: 'demo/sales', organization: 'demo', connection: true, ai: true, dashboard: true, can_connect: true, can_set_ai: true, can_import: true }),
      'GET /api/team-shares': () => ({ shares: [] }),
      'GET /api/dashboards': (req) => {
        const scope = req.query.get('scope');
        if (scope === 'archived') return { dashboards: gone ? [{ ...minePublished, archived: true }] : [] };
        return { dashboards: gone ? [mineDraft] : [mineDraft, minePublished] };
      },
      'POST /api/dashboards/margin/archive': () => {
        gone = true;
        return { name: 'margin' };
      },
    });
    render(<Home team={team} />);
    await waitFor(() => expect(names()).toEqual(['Returns', 'Margin']));
    const reads = server.requests.filter((r) => r.method === 'GET' && r.path === '/api/dashboards').length;
    // Archived from the dashboard's own page, in another tab of the app: the library hears of it.
    await api.archive('margin');
    await waitFor(() => expect(names()).toEqual(['Returns']));
    // The four lists once each, not more.
    expect(server.requests.filter((r) => r.method === 'GET' && r.path === '/api/dashboards').length).toBe(reads + 4);
  });

    it('opens the archive from the address it had before (?scope=archived)', async () => {
    window.history.replaceState(null, '', '/?scope=archived');
    library();
    render(<Home team={team} />);
    await waitFor(() => expect(names()).toEqual(['Stock']));
    expect((screen.getByRole('combobox', { name: t('home.state') }) as HTMLSelectElement).value).toBe('archived');
  });
});

describe('the getting-started steps', () => {
  const status = (over: Partial<GettingStartedStatus>): GettingStartedStatus => ({
    team: 'demo/sales',
    organization: 'demo',
    connection: true,
    ai: false,
    dashboard: true,
    can_connect: true,
    can_set_ai: true,
    can_import: true,
    ...over,
  });

  it('are a line once the team has dashboards, and stay hidden once hidden', async () => {
    fakeServer({ 'GET /api/getting-started': () => status({}) });
    const { unmount } = render(<GettingStarted />);
    const user = userEvent.setup({ delay: null });
    expect(await screen.findByText(t('start.strip.ai'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('start.ai.go') })).toBeTruthy();
    // No list of three steps for a team past its first dashboard.
    expect(screen.queryByText(t('start.intro'))).toBeNull();
    await user.click(screen.getByRole('button', { name: t('start.hide') }));
    expect(screen.queryByText(t('start.strip.ai'))).toBeNull();
    unmount();
    render(<GettingStarted />);
    await waitFor(() => expect(screen.queryByRole('region', { name: t('start.title') })).toBeNull());
    expect(screen.queryByText(t('start.strip.ai'))).toBeNull();
  });

  it('lead the way while the team has no dashboard, and can be hidden too', async () => {
    fakeServer({ 'GET /api/getting-started': () => status({ dashboard: false }) });
    render(<GettingStarted />);
    expect(await screen.findByText(t('start.intro'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('start.hide') })).toBeTruthy();
  });
});
