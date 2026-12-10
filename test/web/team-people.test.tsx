import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../web/src/i18n';
import type { Me, TeamAdmin } from '../../web/src/api';
import { BulkInvite, emailsIn, Members, PeoplePicker } from '../../web/src/pages/TeamPeople';
import { Fail, fakeServer } from './fake-server';

/*
 * A team's people: several invited at once by pasting their addresses, the
 * list searched and filtered, several changed together, and several added to
 * an area at once.
 */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TEAM = 'demo/sales';
const BASE = '/api/admin/teams/demo/sales';
const person = (email: string, name: string, role: 'lead' | 'editor' | 'viewer', areas: string[] = []) => ({ email, name, role, areas, active: true, sso: false, two_factor: false });
const data = {
  name: 'Sales',
  mail: false,
  can_manage_organization: false,
  members: [
    person('me@acme.com', 'Me', 'lead'),
    person('ana@acme.com', 'Ana', 'editor', ['north']),
    person('luis@acme.com', 'Luis', 'viewer'),
    person('marta@acme.com', 'Marta', 'viewer', ['north']),
  ],
  invitations: [{ id: 'i1', email: 'new@acme.com', role: 'viewer', invitedBy: 'Me', createdAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-08T00:00:00Z', expired: false }],
  areas: [
    { id: 'north', name: 'North', members: ['ana@acme.com', 'marta@acme.com'], dashboards: 0 },
    { id: 'south', name: 'South', members: [], dashboards: 0 },
  ],
  connections: [],
} as unknown as TeamAdmin;
const me = { user: { email: 'me@acme.com', name: 'Me' } } as unknown as Me;
const names = () => Array.from(document.querySelectorAll('.lt-row:not(.lt-head):not(.is-invite) .lt-title')).map((s) => s.childNodes[0]?.textContent);

describe('the addresses pasted to invite', () => {
  it('finds each once, as mail programs and spreadsheets give them, and says which are not addresses', () => {
    expect(emailsIn('Ana <ana@acme.com>, luis@acme.com\nLUIS@acme.com; marta@acme.com.\nnot-one@acme bob')).toEqual({
      emails: ['ana@acme.com', 'luis@acme.com', 'marta@acme.com'],
      invalid: ['not-one@acme'],
    });
    expect(emailsIn('just names, no addresses')).toEqual({ emails: [], invalid: [] });
  });
});

describe('inviting several people at once', () => {
  it('invites each with the role chosen, gives the links to pass on, and says who could not be invited', async () => {
    const server = fakeServer({
      [`POST ${BASE}/invitations`]: (r) => {
        const { email } = r.body as { email: string };
        return email === 'taken@acme.com'
          ? new Fail(400, 'taken@acme.com is already in the team.', 'invite.member')
          : { email, sent: false, url: `https://statzy.example/invite/${email}`, expires_at: '2026-12-17T00:00:00Z' };
      },
    });
    const onDone = vi.fn();
    render(<BulkInvite team={TEAM} mail={false} onDone={onDone} onClose={vi.fn()} />);
    const user = userEvent.setup({ delay: null });
    await user.type(screen.getByLabelText(t('people.invite.emails')), 'ana2@acme.com, taken@acme.com nope@acme');
    expect(screen.getByText(new RegExp(t('people.invite.invalid', { list: 'nope@acme' }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeTruthy();
    await user.selectOptions(screen.getByLabelText(t('team.role')), 'editor');
    await user.click(screen.getByRole('button', { name: t('people.invite.submit.other', { n: 2 }) }));
    await waitFor(() => expect(server.to(`POST ${BASE}/invitations`)).toHaveLength(2));
    expect(server.to(`POST ${BASE}/invitations`).map((r) => r.body)).toEqual([
      { email: 'ana2@acme.com', role: 'editor' },
      { email: 'taken@acme.com', role: 'editor' },
    ]);
    expect(await screen.findByText('https://statzy.example/invite/ana2@acme.com')).toBeTruthy();
    expect(screen.getByText(/taken@acme.com is already in the team/)).toBeTruthy();
    expect(onDone).toHaveBeenCalled();
  });
});

describe('the team’s people', () => {
  it('are searched and filtered by role and area; invitations show among them, not under an area', async () => {
    fakeServer({});
    render(<Members team={TEAM} data={data} me={me} reload={async () => undefined} />);
    const user = userEvent.setup({ delay: null });
    expect(names()).toEqual(['Me', 'Ana', 'Luis', 'Marta']);
    expect(screen.getByText('new@acme.com')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: new RegExp(`^${t('people.filter.viewer')}`) }));
    expect(names()).toEqual(['Luis', 'Marta']);
    expect(screen.queryByText('new@acme.com')).toBeNull();
    await user.type(screen.getByRole('searchbox', { name: t('people.search') }), 'mar');
    expect(names()).toEqual(['Marta']);
    await user.clear(screen.getByRole('searchbox', { name: t('people.search') }));
    await user.click(screen.getByRole('button', { name: new RegExp(`^${t('people.filter.all')}`) }));
    await user.selectOptions(screen.getByRole('combobox', { name: t('people.filter.area') }), 'north');
    expect(names()).toEqual(['Ana', 'Marta']);
    await user.selectOptions(screen.getByRole('combobox', { name: t('people.filter.area') }), t('people.filter.noArea'));
    expect(names()).toEqual(['Me', 'Luis']);
  });

  it('acts on those picked together: one’s own row is not among them, and an area gets only who is not in it', async () => {
    const server = fakeServer({
      [`PUT ${BASE}/areas/north/members/luis%40acme.com`]: () => ({ ok: true }),
    });
    const reload = vi.fn(async () => undefined);
    render(<Members team={TEAM} data={data} me={me} reload={reload} />);
    const user = userEvent.setup({ delay: null });
    expect(screen.queryByRole('checkbox', { name: t('people.select', { name: 'Me' }) })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: t('people.selectShown.other', { n: 3 }) }));
    const bar = screen.getByRole('group', { name: t('people.selected.other', { n: 3 }) });
    await user.selectOptions(within(bar).getByRole('combobox', { name: t('people.bulk.toArea') }), 'north');
    await waitFor(() => expect(reload).toHaveBeenCalled());
    // Ana and Marta are in North already: only Luis is added.
    expect(server.requests.filter((r) => r.method === 'PUT').map((r) => r.path)).toEqual([`${BASE}/areas/north/members/luis%40acme.com`]);
    expect(await screen.findByText(t('people.bulk.done.other', { n: 3 }))).toBeTruthy();
  });

  it('asks before giving several people a role, and says who could not be changed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fakeServer({
      [`PATCH ${BASE}/members/luis%40acme.com`]: () => ({ ok: true }),
      [`PATCH ${BASE}/members/marta%40acme.com`]: () => new Fail(400, 'Not now.', 'x'),
    });
    render(<Members team={TEAM} data={data} me={me} reload={async () => undefined} />);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('checkbox', { name: t('people.select', { name: 'Luis' }) }));
    await user.click(screen.getByRole('checkbox', { name: t('people.select', { name: 'Marta' }) }));
    await user.selectOptions(screen.getByRole('combobox', { name: t('people.bulk.role') }), 'editor');
    expect(confirm).toHaveBeenCalledWith(t('people.bulk.confirmRole', { n: 2, role: t('role.editor').toLowerCase() }));
    expect(await screen.findByText(new RegExp(t('people.bulk.done.one', { n: 1 })))).toBeTruthy();
    expect(screen.getByText(/Marta \(Not now\.\)/)).toBeTruthy();
  });

  it('asks before taking several people out of an area with database access of its own', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    const server = fakeServer({
      [`DELETE ${BASE}/areas/north/members/ana%40acme.com`]: () => ({ ok: true }),
      [`DELETE ${BASE}/areas/north/members/marta%40acme.com`]: () => ({ ok: true }),
    });
    const ruled = { ...data, connections: [{ name: 'warehouse', access: [{ area: 'north', area_name: 'North', access: 'own', username: 'north_reader' }] }] } as unknown as TeamAdmin;
    render(<Members team={TEAM} data={ruled} me={me} reload={async () => undefined} />);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('checkbox', { name: t('people.select', { name: 'Ana' }) }));
    await user.click(screen.getByRole('checkbox', { name: t('people.select', { name: 'Marta' }) }));
    const leave = () => user.selectOptions(screen.getByRole('combobox', { name: t('people.bulk.fromArea') }), 'north');
    await leave();
    expect(confirm).toHaveBeenCalledWith(t('team.areas.confirmLeaveMany', { area: 'North', connections: 'warehouse' }));
    expect(server.requests.filter((r) => r.method === 'DELETE')).toEqual([]);
    await leave();
    await waitFor(() => expect(server.requests.filter((r) => r.method === 'DELETE')).toHaveLength(2));
  });
});

describe('picking several people for an area', () => {
  it('searches, ticks several or all shown, and adds them in one go', async () => {
    const onAdd = vi.fn();
    const people = [
      { email: 'ana@acme.com', name: 'Ana' },
      { email: 'luis@acme.com', name: 'Luis' },
      { email: 'marta@acme.com', name: 'Marta' },
    ];
    render(<PeoplePicker people={people} busy={false} label="Add to North" onAdd={onAdd} onCancel={vi.fn()} />);
    const user = userEvent.setup({ delay: null });
    const group = screen.getByRole('group', { name: 'Add to North' });
    await user.type(within(group).getByRole('searchbox'), 'a@');
    expect(within(group).getAllByRole('listitem')).toHaveLength(2);
    await user.click(within(group).getByRole('checkbox', { name: t('people.selectShown.other', { n: 2 }) }));
    await user.clear(within(group).getByRole('searchbox'));
    await user.click(within(group).getByRole('checkbox', { name: /Luis/ }));
    await user.click(within(group).getByRole('button', { name: t('people.picker.add.other', { n: 3 }) }));
    expect(onAdd).toHaveBeenCalledWith(['ana@acme.com', 'marta@acme.com', 'luis@acme.com']);
  });

  it('says so when the whole team is in the area already', () => {
    render(<PeoplePicker people={[]} busy={false} label="Add to North" onAdd={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText(t('people.picker.allIn'))).toBeTruthy();
  });
});
