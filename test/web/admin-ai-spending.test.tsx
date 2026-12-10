import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AiSpending as Spending } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { AiSpending } from '../../web/src/pages/AdminAiSpending';
import { fakeServer } from './fake-server';

/** What the assistant cost in a month, for organization admins. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const month = (over: Partial<Spending> = {}): Spending => ({
  month: '2026-11',
  total_usd: 3.75,
  calls: 4,
  days: [
    { day: '2026-11-03', usd: 1.25 },
    { day: '2026-11-30', usd: 2.5 },
  ],
  teams: [
    { team: 'colombia', name: 'Colombia', usd: 2.5 },
    { team: 'spain', name: 'Spain', usd: 1.25 },
  ],
  people: [
    { name: 'Eva', email: 'eva@demo.com', usd: 2.5 },
    { name: null, email: null, usd: 1.25 },
  ],
  models: [{ model: 'llama3.3', provider: 'openai', usd: 3.75, calls: 4 }],
  purposes: [
    { purpose: 'analysis', usd: 2.5 },
    { purpose: null, usd: 1.25 },
  ],
  tokens: { input: 3000, output: 400, cache_read: 1000, cache_write: 0 },
  ...over,
});

describe('AiSpending', () => {
  it('shows the month by day, team, person, model and task, and moves between months', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T12:00:00') });
    const server = fakeServer({
      'GET /api/admin/orgs/demo/ai/usage': (r) => (r.query.get('month') === '2026-11' ? month() : month({ month: r.query.get('month') ?? '2026-12', calls: 0, total_usd: 0, days: [], teams: [], people: [], models: [], purposes: [] })),
    });
    render(<AiSpending org="demo" />);
    // The current month first, then the one before.
    await screen.findByText(t('ai.spending.none'));
    expect(server.requests[0]!.query.get('month')).toBe('2026-12');
    expect((screen.getByRole('button', { name: t('ai.spending.next') }) as HTMLButtonElement).disabled).toBe(true);
    const user = userEvent.setup({ delay: null, advanceTimers: () => undefined });
    await user.click(screen.getByRole('button', { name: t('ai.spending.prev') }));
    await screen.findByText(t('ai.spending.byTeam'));
    expect(screen.getByText('$3.75', { selector: 'strong' })).toBeTruthy();
    expect(screen.getByText(t('ai.spending.calls.other', { n: 4 }), { exact: false })).toBeTruthy();
    // A bar for each day of November.
    expect(screen.getByRole('img', { name: t('ai.spending.days') }).children).toHaveLength(30);
    const tables = screen.getAllByRole('table');
    const byPerson = tables.find((tb) => within(tb).queryByText(t('ai.spending.byPerson')))!;
    expect(within(byPerson).getByText(t('ai.spending.gone'))).toBeTruthy();
    const byTask = tables.find((tb) => within(tb).queryByText(t('ai.spending.byTask')))!;
    expect(within(byTask).getByText(t('ai.role.analysis'))).toBeTruthy();
    expect(within(byTask).getByText(t('ai.spending.otherTask'))).toBeTruthy();
    // A quarter of the input came from the cache.
    expect(screen.getByText(t('ai.spending.cache', { pct: '25%' }), { exact: false })).toBeTruthy();
    vi.useRealTimers();
  });

  it('downloads the month as CSV, a name that starts like a formula kept as text', async () => {
    fakeServer({ 'GET /api/admin/orgs/demo/ai/usage': () => month({ teams: [{ team: 'colombia', name: 'Colombia', usd: 2.5 }, { team: 'x', name: '=1+1', usd: 1.25 }] }) });
    const made: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      made.push(b as Blob);
      return 'blob:spending';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    render(<AiSpending org="demo" />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('ai.spending.csv') }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    const bytes = new Uint8Array(await made[0]!.arrayBuffer());
    // A byte order mark first, so a spreadsheet reads the names' accents.
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = await made[0]!.text();
    expect(text.split('\r\n').slice(0, 4)).toEqual(['kind,name,usd', 'team,Colombia,2.5', "team,'=1+1,1.25", 'person,eva@demo.com,2.5']);
    expect(text).toContain('task,analysis,2.5');
  });
});
