import { useState, type FormEvent, useId } from 'react';
import { Search, Trash2, UserPlus, X } from 'lucide-react';
import { admin, type Delivery, type Invitation, type Me, type Role, type TeamAdmin } from '../api';
import { plural, t, type MessageKey } from '../i18n';
import { confirmAction, CopyButton, DeliveryNote, ErrorText, formatDate, Icon, InfoTip, ListTable, Notice, SavedMark, SettingRow, SettingsSection, useAction, useSavedMark, WarnTag, type ListColumn } from '../ui';
import { matches } from '../lib/text';

/*
 * A team's people and areas. A team can be large (a call centre's agents): its people can be searched and
 * filtered by role and area, selected and changed together (a role, an area, leaving the team), and invited
 * several at once by pasting their addresses. An area takes several people at once from a list to tick.
 */

export const ROLES: Role[] = ['lead', 'editor', 'viewer'];

/** The most a person may invite in an hour (the server's brake): more than this, pasted at once, is said before. */
import { INVITATIONS_PER_HOUR } from '../../../src/shared/limits';

export { INVITATIONS_PER_HOUR };

/**
 * The addresses in what was pasted, one per line or separated by commas, semicolons or spaces, the same one
 * once; also "Ana <ana@example.com>" as mail programs copy it. Words without an @ (names) are left out; those
 * with one that is not an address are returned apart, to say so.
 */
export function emailsIn(text: string): { emails: string[]; invalid: string[] } {
  const emails: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.match(/[^\s,;<>"'()]+@[^\s,;<>"'()]*/g) ?? []) {
    const email = raw.replace(/[.:]+$/, '').toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);
    (/^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/.test(email) ? emails : invalid).push(email);
  }
  return { emails, invalid };
}

/** A message for what failed, without the error's own prefix. */
const failure = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The connections an area queries otherwise than with the team's database user: leaving it changes what its people read. */
export function ruledConnections(data: TeamAdmin, area: string): string {
  return data.connections
    .filter((c) => c.access.some((x) => x.area === area))
    .map((c) => c.name)
    .join(', ');
}

// ---------------------------------------------------------------- invitations

/*
 * A pending invitation is a row among the people of the list it belongs to (a team's, an organization's admins):
 * its address and that it is pending where the name goes, and what to do with it where the buttons go.
 */

/** Who was invited, that it is pending (or expired), and who invited them until when. */
export function InvitationName({ invitation: inv }: { invitation: Invitation }) {
  return (
    <>
      <span className="lt-title">
        {inv.email}
        {inv.expired ? <WarnTag>{t('invite.expiredTag')}</WarnTag> : <span className="tag">{t('sec.pendingTag')}</span>}
      </span>
      {!inv.expired && <span className="lt-sub">{t('invite.pendingMeta', { inviter: inv.invitedBy ?? '—', date: formatDate(inv.expiresAt) })}</span>}
    </>
  );
}

/** Sending it again (or a new link, with no email here), or withdrawing it. */
export function InvitationActions(props: { busy: boolean; mail: boolean; onRenew: () => void; onWithdraw: () => void }) {
  return (
    <>
      <button type="button" className="btn btn-small" disabled={props.busy} onClick={props.onRenew}>
        {props.mail ? t('invite.resend') : t('invite.newLink')}
      </button>
      <button type="button" className="btn btn-small btn-ghost" disabled={props.busy} onClick={props.onWithdraw}>
        {t('invite.withdraw')}
      </button>
    </>
  );
}

/** What inviting each address gave: sent, a link to pass on (no email here), or why not. */
interface InviteResult {
  email: string;
  delivery?: Delivery;
  error?: string;
}

/**
 * Inviting several people at once: their addresses pasted (from a spreadsheet, a mail, one per line), all with
 * one role. Each address is invited in turn; what each gave shows after, with the links to pass on when there
 * is no email here.
 */
export function BulkInvite(props: { team: string; mail: boolean; onDone: () => Promise<void> | void; onClose: () => void }) {
  const uid = useId();
  const [text, setText] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [results, setResults] = useState<InviteResult[] | null>(null);
  const action = useAction();
  const { emails, invalid } = emailsIn(text);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const done: InviteResult[] = [];
      for (const email of emails) {
        try {
          done.push({ email, delivery: await admin.invite(props.team, email, role) });
        } catch (err) {
          done.push({ email, error: failure(err) });
        }
        setResults([...done]);
      }
      setText('');
      await props.onDone();
    });
  };

  const sent = results?.filter((r) => r.delivery) ?? [];
  const failed = results?.filter((r) => r.error) ?? [];
  return (
    <div className="bulk-invite">
      <form className="stack-tight" onSubmit={submit}>
        <label className="field">
          <span>{t('people.invite.emails')}</span>
          <textarea
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'ana@empresa.com\nluis@empresa.com, marta@empresa.com'}
            spellCheck={false}
            autoCapitalize="none"
            aria-describedby={`${uid}-bulk-invite-hint`}
          />
        </label>
        <p id={`${uid}-bulk-invite-hint`} className="muted small">
          {emails.length ? plural(emails.length, 'people.invite.found.one', 'people.invite.found.other') : t('people.invite.hint')}
          {invalid.length > 0 && ` ${t('people.invite.invalid', { list: invalid.join(', ') })}`}
          {emails.length > INVITATIONS_PER_HOUR && ` ${t('people.invite.tooMany', { n: INVITATIONS_PER_HOUR })}`}
        </p>
        <div className="row">
          <label className="field inline">
            <span>{t('team.role')}</span>
            <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`role.${r}` as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <span className="grow" />
          <button type="button" className="btn btn-small btn-ghost" onClick={props.onClose}>
            {results ? t('common.close') : t('common.cancel')}
          </button>
          <button type="submit" className="btn btn-small btn-primary" disabled={action.busy || emails.length === 0}>
            <Icon icon={UserPlus} />
            {emails.length ? plural(emails.length, 'people.invite.submit.one', 'people.invite.submit.other') : t('people.invite.open')}
          </button>
        </div>
      </form>
      {results && (
        <div className="stack-tight" role="status">
          {sent.length > 0 && <p className="small">{plural(sent.length, 'people.invite.done.one', 'people.invite.done.other')}</p>}
          {/* No email here: the links, to pass on. */}
          {sent.some((r) => !r.delivery!.sent) && (
            <ul className="invite-links">
              {sent
                .filter((r) => !r.delivery!.sent)
                .map((r) => (
                  <li key={r.email}>
                    <span className="small">{r.email}</span>
                    <code>{r.delivery!.url}</code>
                    <CopyButton text={r.delivery!.url ?? ''} />
                  </li>
                ))}
            </ul>
          )}
          {failed.map((r) => (
            <ErrorText key={r.email} small>
              {t('people.invite.failed', { email: r.email, reason: r.error! })}
            </ErrorText>
          ))}
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------------------- members

type RoleFilter = 'all' | Role | 'pending';
type Member = TeamAdmin['members'][number];
/** A row of the people's list: someone in the team (i numbers it among those shown), or an invitation pending. */
type PersonRow = { kind: 'member'; m: Member; i: number } | { kind: 'invite'; inv: Invitation };
/** In the area filter: no area. */
const NO_AREA = ' none';

export function Members({ team, data, me, reload }: { team: string; data: TeamAdmin; me: Me; reload: () => Promise<void> }) {
  const uid = useId();
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [areaFilter, setAreaFilter] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);
  const [notice, setNotice] = useState<{ text: string; warn: boolean } | null>(null);
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const action = useAction();
  const saved = useSavedMark();
  const areaName = (id: string) => data.areas.find((a) => a.id === id)?.name ?? id;
  const nameOf = (email: string) => data.members.find((m) => m.email === email)?.name ?? email;
  const leads = data.members.filter((m) => m.role === 'lead').length;
  /** The team's only lead: neither removed nor made something else, or the team would have nobody to run it. */
  const lastLead = (m: Member) => m.role === 'lead' && leads === 1;

  const found = (text: string) => matches(text, query);
  const shown = roleFilter === 'pending' ? [] : data.members.filter(
    (m) =>
      (found(m.name) || found(m.email)) &&
      (roleFilter === 'all' || m.role === roleFilter) &&
      (areaFilter === '' || (areaFilter === NO_AREA ? m.areas.length === 0 : m.areas.includes(areaFilter))),
  );
  // Invitations are nobody's area yet: they show with every area, under no area chosen.
  const invitations = (roleFilter === 'all' || roleFilter === 'pending') && areaFilter === '' ? data.invitations.filter((i) => found(i.email)) : [];
  // One's own role is changed one by one, asked first: not among the people acted on together.
  const selectable = shown.filter((m) => m.email !== me.user.email);
  const picked = selected.filter((email) => data.members.some((m) => m.email === email));
  const allShown = selectable.length > 0 && selectable.every((m) => picked.includes(m.email));
  const toggle = (email: string) => setSelected((now) => (now.includes(email) ? now.filter((e) => e !== email) : [...now, email]));
  const count = (r: RoleFilter) => (r === 'all' ? data.members.length : r === 'pending' ? data.invitations.length : data.members.filter((m) => m.role === r).length);

  /** Does the same to each picked person in turn, and says how it went: done for so many, and who could not and why. */
  const together = (work: (email: string) => Promise<unknown>, doneKey: 'people.bulk.done') =>
    void action.run(async () => {
      setNotice(null);
      const failed: string[] = [];
      let done = 0;
      for (const email of picked) {
        try {
          await work(email);
          done++;
        } catch (err) {
          failed.push(`${nameOf(email)} (${failure(err)})`);
        }
      }
      setSelected([]);
      await reload();
      setNotice({
        text: [done ? plural(done, `${doneKey}.one` as MessageKey, `${doneKey}.other` as MessageKey) : '', failed.length ? t('people.bulk.failed', { list: failed.join('; ') }) : '']
          .filter(Boolean)
          .join(' '),
        warn: failed.length > 0,
      });
    });

  const bulkRole = async (role: Role) => {
    const roleName = t(`role.${role}` as MessageKey).toLowerCase();
    if (!(await confirmAction(t('people.bulk.confirmRole', { n: picked.length, role: roleName }), { confirm: t('team.role.change') }))) return;
    together((email) => admin.setRole(team, email, role), 'people.bulk.done');
  };
  const bulkToArea = (area: string) => together((email) => (data.areas.find((a) => a.id === area)?.members.includes(email) ? Promise.resolve() : admin.addToArea(team, area, email)), 'people.bulk.done');
  const bulkFromArea = async (area: string) => {
    const connections = ruledConnections(data, area);
    const name = data.areas.find((a) => a.id === area)?.name ?? area;
    if (connections && !(await confirmAction(t('team.areas.confirmLeaveMany', { area: name, connections }), { confirm: t('common.remove') }))) return;
    together((email) => (data.areas.find((a) => a.id === area)?.members.includes(email) ? admin.removeFromArea(team, area, email) : Promise.resolve()), 'people.bulk.done');
  };
  const bulkRemove = async () => {
    if (!(await confirmAction(t('people.bulk.confirmRemove', { n: picked.length, team: data.name }), { danger: true, confirm: t('common.remove') }))) return;
    together((email) => admin.removeMember(team, email), 'people.bulk.done');
  };

  const filters: RoleFilter[] = ['all', 'lead', 'editor', 'viewer', ...(data.invitations.length ? (['pending'] as const) : [])];

  // The people shown, then the invitations still pending: a row each, on the same columns.
  const rows: PersonRow[] = [...shown.map((m, i) => ({ kind: 'member' as const, m, i })), ...invitations.map((inv) => ({ kind: 'invite' as const, inv }))];
  const changeRole = async (m: Member, next: Role) => {
    const roleName = t(`role.${next}` as MessageKey).toLowerCase();
    // Changing one's own role, or taking a lead's away, can lock people out: it is asked first.
    // The select shows the saved role until then, so cancelling leaves it as it was.
    if (m.email === me.user.email && !(await confirmAction(t('team.role.confirmSelf', { role: roleName }), { danger: true, confirm: t('team.role.change') }))) return;
    if (
      m.email !== me.user.email &&
      m.role === 'lead' &&
      next !== 'lead' &&
      !(await confirmAction(t('team.role.confirmLead', { name: m.name, team: data.name, role: roleName }), { danger: true, confirm: t('team.role.change') }))
    )
      return;
    void action.run(async () => {
      await admin.setRole(team, m.email, next);
      await reload();
      saved.mark(m.email);
    });
  };
  const columns: ListColumn<PersonRow>[] = [
    {
      key: 'select',
      kind: 'select',
      width: 'max-content',
      title: (
        <input
          type="checkbox"
          aria-label={plural(selectable.length, 'people.selectShown.one', 'people.selectShown.other')}
          checked={allShown}
          disabled={selectable.length === 0}
          onChange={() => setSelected(allShown ? [] : selectable.map((m) => m.email))}
        />
      ),
      // One's own row has no box: one's own role is changed alone, asked first.
      cell: (r) =>
        r.kind === 'member' && r.m.email !== me.user.email ? (
          <input type="checkbox" aria-label={t('people.select', { name: r.m.name })} checked={picked.includes(r.m.email)} onChange={() => toggle(r.m.email)} />
        ) : null,
    },
    {
      key: 'person',
      kind: 'name',
      width: 'minmax(200px, 1.4fr)',
      title: t('admin.people.person'),
      cell: (r) =>
        r.kind === 'member' ? (
          <>
            <span className="lt-title">
              {r.m.name}
              {r.m.email === me.user.email && <span className="muted">({t('team.you')})</span>}
            </span>
            <span className="lt-sub">{r.m.email}</span>
          </>
        ) : (
          <InvitationName invitation={r.inv} />
        ),
    },
    {
      key: 'areas',
      kind: 'text',
      width: 'minmax(0, 1fr)',
      title: t('team.tab.areas'),
      cell: (r) => (r.kind === 'member' && r.m.areas.length ? r.m.areas.map(areaName).join(', ') : null),
    },
    {
      key: 'access',
      kind: 'text',
      width: 'minmax(min-content, 0.8fr)',
      title: t('admin.people.access'),
      cell: (r) =>
        r.kind === 'member' && (!r.m.active || r.m.sso || r.m.two_factor) ? (
          <span className="lt-tags">
            {!r.m.active && <WarnTag>{t('admin.people.noPassword')}</WarnTag>}
            {r.m.sso && (
              <span className="tag" title={t('team.ssoMemberHint')}>
                {t('team.ssoMember')}
              </span>
            )}
            {r.m.two_factor && (
              <span className="tag good" title={t('team.tfHint')}>
                {t('team.tf')}
              </span>
            )}
          </span>
        ) : null,
    },
    {
      key: 'role',
      kind: 'controls',
      width: 'max-content',
      title: t('team.role'),
      cell: (r) => {
        if (r.kind === 'invite') return r.inv.role ? <span className="muted small">{t(`role.${r.inv.role}` as MessageKey)}</span> : null;
        const m = r.m;
        return (
          <>
            <SavedMark show={saved.saved === m.email} />
            <select
              aria-label={t('team.roleOf', { name: m.name })}
              value={m.role}
              disabled={action.busy || lastLead(m)}
              aria-describedby={lastLead(m) ? `${uid}-last-lead-${r.i}` : undefined}
              onChange={(e) => void changeRole(m, e.target.value as Role)}
            >
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {t(`role.${role}` as MessageKey)}
                </option>
              ))}
            </select>
          </>
        );
      },
    },
    {
      key: 'actions',
      kind: 'controls',
      width: 'max-content',
      title: t('common.actions'),
      quietTitle: true,
      cell: (r) => {
        if (r.kind === 'invite') {
          return (
            <InvitationActions
              busy={action.busy}
              mail={data.mail}
              onRenew={() =>
                void action.run(async () => {
                  setDelivery(await admin.renewInvitation(team, r.inv.id));
                  await reload();
                })
              }
              onWithdraw={() =>
                void action.run(async () => {
                  await admin.withdrawInvitation(team, r.inv.id);
                  await reload();
                })
              }
            />
          );
        }
        const m = r.m;
        return (
          <>
            {/* Someone who lost their phone and their recovery codes: an organization admin takes it off. */}
            {m.two_factor && data.can_manage_organization && m.email !== me.user.email && (
              <button
                type="button"
                className="btn btn-small btn-ghost"
                disabled={action.busy}
                onClick={() => {
                  void action.confirmRun(t('team.tfResetConfirm', { name: m.name }), { danger: true, confirm: t('team.tfReset') }, async () => {
                    await admin.resetTwoFactor(team, m.email);
                    await reload();
                  });
                }}
              >
                {t('team.tfReset')}
              </button>
            )}
            {/* The team keeps one lead: instead of a button that would fail, its role is locked and an ⓘ says why. */}
            {lastLead(m) ? (
              <>
                <span className="sr-only" id={`${uid}-last-lead-${r.i}`}>
                  {t('team.lastLead')}
                </span>
                <InfoTip text={t('team.lastLead')} about={m.name} />
              </>
            ) : (
              <button
                type="button"
                className="btn btn-small btn-ghost btn-danger-quiet"
                disabled={action.busy}
                aria-label={`${t('common.remove')} ${m.name}`}
                onClick={() => {
                  void action.confirmRun(t('team.confirmRemove', { name: m.name, team: data.name }), { danger: true, confirm: t('common.remove') }, async () => {
                    await admin.removeMember(team, m.email);
                    await reload();
                  });
                }}
              >
                {t('common.remove')}
              </button>
            )}
          </>
        );
      },
    },
  ];

  return (
    <SettingsSection
      wide
      title={plural(data.members.length, 'sec.members.one', 'sec.members.other')}
      description={t('team.rolesHint')}
      action={
        inviting ? undefined : (
          <button type="button" className="btn btn-small btn-primary" onClick={() => setInviting(true)}>
            <Icon icon={UserPlus} />
            {t('people.invite.open')}
          </button>
        )
      }
    >
      {inviting && (
        <div className="set-row">
          <div className="set-extra">
            <BulkInvite team={team} mail={data.mail} onDone={reload} onClose={() => setInviting(false)} />
          </div>
        </div>
      )}
      <div className="people-tools">
        <label className="search-field">
          <Icon icon={Search} />
          <span className="sr-only">{t('people.search')}</span>
          <input type="search" value={query} placeholder={t('people.search')} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="seg" role="group" aria-label={t('team.role')}>
          {filters.map((f) => (
            <button key={f} type="button" aria-pressed={roleFilter === f} onClick={() => setRoleFilter(f)}>
              {t(`people.filter.${f}` as MessageKey)} <span className="count">{count(f)}</span>
            </button>
          ))}
        </div>
        {data.areas.length > 0 && (
          <select aria-label={t('people.filter.area')} value={areaFilter} onChange={(e) => setAreaFilter(e.target.value)}>
            <option value="">{t('people.filter.anyArea')}</option>
            {data.areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
            <option value={NO_AREA}>{t('people.filter.noArea')}</option>
          </select>
        )}
      </div>
      {/* What to do with the people picked: here, while there are some. */}
      {picked.length > 0 && (
        <div className="people-bulk" role="group" aria-label={plural(picked.length, 'people.selected.one', 'people.selected.other')}>
          <strong className="small">{plural(picked.length, 'people.selected.one', 'people.selected.other')}</strong>
          <select aria-label={t('people.bulk.role')} value="" disabled={action.busy} onChange={(e) => e.target.value && void bulkRole(e.target.value as Role)}>
            <option value="">{t('people.bulk.role')}</option>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {t(`role.${r}` as MessageKey)}
              </option>
            ))}
          </select>
          {data.areas.length > 0 && (
            <>
              <select aria-label={t('people.bulk.toArea')} value="" disabled={action.busy} onChange={(e) => e.target.value && bulkToArea(e.target.value)}>
                <option value="">{t('people.bulk.toArea')}</option>
                {data.areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <select aria-label={t('people.bulk.fromArea')} value="" disabled={action.busy} onChange={(e) => e.target.value && void bulkFromArea(e.target.value)}>
                <option value="">{t('people.bulk.fromArea')}</option>
                {data.areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </>
          )}
          <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} onClick={() => void bulkRemove()}>
            <Icon icon={Trash2} />
            {t('people.bulk.remove')}
          </button>
          <button type="button" className="btn btn-small btn-ghost btn-icon" aria-label={t('people.bulk.clear')} title={t('people.bulk.clear')} onClick={() => setSelected([])}>
            <Icon icon={X} />
          </button>
        </div>
      )}
      {(notice || action.error) && (
        <div className="set-row">
          {notice && (
            <Notice tone={notice.warn ? 'warn' : 'good'} onClose={() => setNotice(null)}>
              <p>{notice.text}</p>
            </Notice>
          )}
          <ErrorText>{action.error}</ErrorText>
        </div>
      )}
      {delivery && (
        <div className="set-row">
          <DeliveryNote delivery={delivery} onClose={() => setDelivery(null)} />
        </div>
      )}
      {rows.length > 0 ? (
        <ListTable
          label={plural(data.members.length, 'sec.members.one', 'sec.members.other')}
          columns={columns}
          rows={rows}
          rowKey={(r) => (r.kind === 'member' ? r.m.email : `invitation-${r.inv.id}`)}
          rowClass={(r) => (r.kind === 'invite' ? 'is-invite' : picked.includes(r.m.email) ? 'is-selected' : undefined)}
        />
      ) : (
        <div className="set-row">
          <p className="muted">{t('people.none')}</p>
        </div>
      )}
    </SettingsSection>
  );
}

// ---------------------------------------------------------------------- areas

/**
 * Picking several of the team's people at once: a search, a box to tick for each, and one button for all of
 * them. The people already where they would go are not offered.
 */
export function PeoplePicker(props: {
  people: { email: string; name: string }[];
  busy: boolean;
  /** What the group of boxes is for, read by screen readers: "Add to North". */
  label: string;
  onAdd: (emails: string[]) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const shown = props.people.filter((p) => matches(`${p.name} ${p.email}`, query));
  const allShown = shown.length > 0 && shown.every((p) => picked.includes(p.email));
  if (props.people.length === 0) {
    return (
      <div className="people-picker">
        <p className="muted small">{t('people.picker.allIn')}</p>
        <div className="row end">
          <button type="button" className="btn btn-small btn-ghost" onClick={props.onCancel}>
            {t('common.close')}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="people-picker" role="group" aria-label={props.label}>
      <div className="row">
        <label className="search-field grow">
          <Icon icon={Search} />
          <span className="sr-only">{t('people.search')}</span>
          <input type="search" value={query} placeholder={t('people.search')} onChange={(e) => setQuery(e.target.value)} autoFocus />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={allShown}
            disabled={shown.length === 0}
            onChange={() => setPicked((now) => (allShown ? now.filter((e) => !shown.some((p) => p.email === e)) : [...new Set([...now, ...shown.map((p) => p.email)])]))}
          />
          {plural(shown.length, 'people.selectShown.one', 'people.selectShown.other')}
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="muted small">{t('people.none')}</p>
      ) : (
        <ul className="people-picker-list">
          {shown.map((p) => (
            <li key={p.email}>
              <label className="check">
                <input type="checkbox" checked={picked.includes(p.email)} onChange={() => setPicked((now) => (now.includes(p.email) ? now.filter((e) => e !== p.email) : [...now, p.email]))} />
                <span>{p.name}</span>
                <span className="muted small">{p.email}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="row end">
        <button type="button" className="btn btn-small btn-ghost" onClick={props.onCancel}>
          {t('common.cancel')}
        </button>
        <button type="button" className="btn btn-small btn-primary" disabled={props.busy || picked.length === 0} onClick={() => props.onAdd(picked)}>
          {picked.length ? plural(picked.length, 'people.picker.add.one', 'people.picker.add.other') : t('areas.addPeople')}
        </button>
      </div>
    </div>
  );
}

export function Areas({ team, data, reload }: { team: string; data: TeamAdmin; reload: () => Promise<void> }) {
  const uid = useId();
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  // The area whose people are being picked: one at a time, and a new one at once.
  const [adding, setAdding] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useAction();
  const personName = (email: string) => data.members.find((m) => m.email === email)?.name ?? email;

  const create = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const area = await admin.createArea(team, name);
      setName('');
      await reload();
      // A new area is empty: its people are picked right away.
      setAdding(area.id);
    });
  };

  const addPeople = (area: TeamAdmin['areas'][number], emails: string[]) =>
    void action.run(async () => {
      const failed: string[] = [];
      for (const email of emails) {
        try {
          await admin.addToArea(team, area.id, email);
        } catch (err) {
          failed.push(`${personName(email)} (${failure(err)})`);
        }
      }
      setAdding(null);
      await reload();
      setNotice(failed.length ? t('people.bulk.failed', { list: failed.join('; ') }) : plural(emails.length, 'people.picker.added.one', 'people.picker.added.other', { area: area.name }));
    });

  return (
    <SettingsSection wide title={plural(data.areas.length, 'sec.areas.one', 'sec.areas.other')} description={t('sec.areas.desc')} info={t('team.areas.intro')}>
      {(action.error || notice) && (
        <div className="set-row">
          {notice && (
            <Notice tone="good" onClose={() => setNotice(null)}>
              <p>{notice}</p>
            </Notice>
          )}
          <ErrorText>{action.error}</ErrorText>
        </div>
      )}
      {data.areas.length === 0 && (
        <div className="set-row">
          <p className="muted">{t('team.areas.empty')}</p>
        </div>
      )}
      {data.areas.length > 0 && (
        <ListTable
          label={plural(data.areas.length, 'sec.areas.one', 'sec.areas.other')}
          rows={data.areas}
          rowKey={(area) => area.id}
          columns={[
            {
              key: 'name',
              kind: 'name',
              width: 'minmax(160px, 1fr)',
              title: t('people.filter.area'),
              cell: (area) => <span className="lt-title">{area.name}</span>,
            },
            {
              key: 'people',
              kind: 'text',
              width: 'minmax(0, 3fr)',
              title: t('team.group.people'),
              cell: (area) =>
                area.members.length > 0 ? (
                  <div className="chips">
                    {area.members.map((email) => (
                      <span key={email} className="person-chip">
                        {personName(email)}
                        <button
                          type="button"
                          aria-label={t('team.areas.removePerson', { name: personName(email), area: area.name })}
                          disabled={action.busy}
                          onClick={() => {
                            const leave = async () => {
                              await admin.removeFromArea(team, area.id, email);
                              await reload();
                            };
                            // Leaving an area with access of its own puts the person on the team's database user: asked first.
                            const connections = ruledConnections(data, area.id);
                            if (connections) void action.confirmRun(t('team.areas.confirmLeave', { name: personName(email), area: area.name, connections }), { confirm: t('common.remove') }, leave);
                            else void action.run(leave);
                          }}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null,
            },
            { key: 'dashboards', kind: 'text', width: 'max-content', title: t('team.group.dashboards'), cell: (area) => String(area.dashboards) },
            {
              key: 'actions',
              kind: 'controls',
              width: 'max-content',
              title: t('common.actions'),
              quietTitle: true,
              cell: (area) => (
                <>
                  {adding !== area.id && data.members.some((m) => !area.members.includes(m.email)) && (
                    <button type="button" className="btn btn-small" onClick={() => setAdding(area.id)}>
                      <Icon icon={UserPlus} />
                      {t('areas.addPeople')}
                    </button>
                  )}
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => setRenaming({ id: area.id, name: area.name })}>
                    {t('org.rename')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-small btn-ghost btn-danger-quiet"
                    disabled={action.busy}
                    aria-label={`${t('common.delete')} ${area.name}`}
                    onClick={() => {
                      void action.confirmRun(t('team.areas.confirmDelete', { name: area.name }), { danger: true, confirm: t('common.delete') }, async () => {
                        await admin.deleteArea(team, area.id);
                        await reload();
                      });
                    }}
                  >
                    <Icon icon={Trash2} />
                  </button>
                </>
              ),
            },
          ]}
          // Under the area, across it: its new name being written, or its people being picked.
          detail={(area) =>
            renaming?.id !== area.id && adding !== area.id ? null : (
            <>
              {renaming?.id === area.id && (
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void action.run(async () => {
                      await admin.renameArea(team, area.id, renaming.name);
                      setRenaming(null);
                      await reload();
                    });
                  }}
                >
                  <label className="field grow">
                    <span>{t('team.areas.name')}</span>
                    <input required value={renaming.name} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} autoFocus />
                  </label>
                  <button type="submit" className="btn btn-primary field-button">
                    {t('common.save')}
                  </button>
                  <button type="button" className="btn btn-ghost field-button" onClick={() => setRenaming(null)}>
                    {t('common.cancel')}
                  </button>
                </form>
              )}
              {adding === area.id && (
                <PeoplePicker
                  people={data.members.filter((m) => !area.members.includes(m.email))}
                  busy={action.busy}
                  label={t('people.picker.label', { area: area.name })}
                  onAdd={(emails) => addPeople(area, emails)}
                  onCancel={() => setAdding(null)}
                />
              )}
            </>
            )
          }
        />
      )}
      <SettingRow
        id={`${uid}-area-new`}
        label={t('team.areas.new')}
        control={
          <form className="row" onSubmit={create}>
            <input id={`${uid}-area-new`} className="set-input" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="btn btn-small btn-primary" disabled={action.busy}>
              {t('common.create')}
            </button>
          </form>
        }
      />
    </SettingsSection>
  );
}
