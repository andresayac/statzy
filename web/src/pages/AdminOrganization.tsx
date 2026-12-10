import { useCallback, useState, type FormEvent, useId } from 'react';
import { admin, RETENTION_CHOICES, SESSION_IDLE_CHOICES, TOKEN_MAX_CHOICES, type Delivery, type Invitation, type OrganizationAdmin, type Retention, type SessionLimits, type AuditFilters } from '../api';
import { plural, t, type MessageKey } from '../i18n';
import { Link, useLocation } from '../router';
import { useTabTitle } from '../tabs';
import { Breadcrumbs, DeliveryNote, ErrorText, Icon, ListTable, SavedMark, useAction, useLoad, useSavedMark, confirmAction, PageLoading, SettingRow, SettingsSection, Switch, LoadFailed, StaleNotice } from '../ui';
import { Archive, History, Palette, ShieldCheck, Sparkles, Users, type LucideIcon } from 'lucide-react';
import { InvitationActions, InvitationName } from './TeamPeople';
import { AssistantSettings } from './AdminAssistant';
import { AuditLog } from './AdminAudit';
import { AuditSinkSetting } from './AdminAuditSink';
import { DesignSystemsSetting } from './AdminDesignSystems';
import { SsoSetting } from './AdminSso';
import { DomainsSetting } from './AdminDomains';
import { ScimSetting } from './AdminScim';

/** Share links on or off for every team of the organization; while off, the links that exist stop working (asked first). */
function ShareLinksRow({ org, enabled, active, reload }: { org: string; enabled: boolean; active: number; reload: () => Promise<void> | void }) {
  const uid = useId();
  const action = useAction();
  const toggle = async () => {
    if (enabled && !(await confirmAction(t('org.share.confirmOff', { n: active }), { danger: true, confirm: t('org.share.turnOff') }))) return;
    void action.run(async () => {
      await admin.setShareLinks(org, !enabled);
      await reload();
    });
  };
  return (
    <SettingRow
      id={`${uid}-share-links`}
      label={t('org.share.title')}
      description={`${t('sec.share.desc')} ${plural(active, 'org.share.active.one', 'org.share.active.other')}.`}
      info={t('org.share.intro')}
      control={<Switch id={`${uid}-share-links`} checked={enabled} disabled={action.busy} describedBy={`${uid}-share-links-desc`} onChange={() => void toggle()} />}
    >
      <ErrorText>{action.error}</ErrorText>
    </SettingRow>
  );
}

/** Whether the organization's teams may post outside the platform: Slack, Teams, a webhook. Off until turned on. */
function ChannelsRow({ org, allowed, reload }: { org: string; allowed: boolean; reload: () => Promise<void> | void }) {
  const uid = useId();
  const action = useAction();
  const toggle = () =>
    void action.run(async () => {
      await admin.setChannelsAllowed(org, !allowed);
      await reload();
    });
  return (
    <SettingRow
      id={`${uid}-channels`}
      label={t('org.channels.title')}
      description={t('org.channels.desc')}
      control={<Switch id={`${uid}-channels`} checked={allowed} disabled={action.busy} describedBy={`${uid}-channels-desc`} onChange={toggle} />}
    >
      <ErrorText>{action.error}</ErrorText>
    </SettingRow>
  );
}

/** Whether the teams' leads see who read each dashboard (usage), or counts only. */
function ReaderNamesRow({ org, on, reload }: { org: string; on: boolean; reload: () => Promise<void> | void }) {
  const uid = useId();
  const action = useAction();
  const toggle = () =>
    void action.run(async () => {
      await admin.setReaderNames(org, !on);
      await reload();
    });
  return (
    <SettingRow
      id={`${uid}-usage-names`}
      label={t('org.usageNames.title')}
      description={t('org.usageNames.desc')}
      control={<Switch id={`${uid}-usage-names`} checked={on} disabled={action.busy} describedBy={`${uid}-usage-names-desc`} onChange={toggle} />}
    >
      <ErrorText>{action.error}</ErrorText>
    </SettingRow>
  );
}

/** Two-step sign-in required of the organization's members who sign in with a password: they set it up at their next sign-in. */
function TwoFactorRow({ org, required, reload }: { org: string; required: boolean; reload: () => Promise<void> | void }) {
  const uid = useId();
  const action = useAction();
  const toggle = async () => {
    if (!required && !(await confirmAction(t('org.tf.confirmOn'), { confirm: t('org.tf.turnOn') }))) return;
    void action.run(async () => {
      await admin.setTwoFactorRequired(org, !required);
      await reload();
    });
  };
  return (
    <SettingRow
      id={`${uid}-two-factor`}
      label={t('org.tf.title')}
      description={t('sec.tf.desc')}
      info={t('org.tf.intro')}
      control={<Switch id={`${uid}-two-factor`} checked={required} disabled={action.busy} describedBy={`${uid}-two-factor-desc`} onChange={() => void toggle()} />}
    >
      <ErrorText>{action.error}</ErrorText>
    </SettingRow>
  );
}

/**
 * How long the organization's people stay signed in: a session unused for so
 * long ends, and a personal token lasts at most so many days. Limiting tokens
 * shortens the ones that last longer, which is said before.
 */
function SessionLimitRows({ org, limits, reload }: { org: string; limits: SessionLimits; reload: () => Promise<void> | void }) {
  const uid = useId();
  const action = useAction();
  const saved = useSavedMark();
  const [notice, setNotice] = useState('');
  const choose = async (change: Partial<SessionLimits>, field: 'idle' | 'tokens') => {
    const days = change.token_max_days;
    const shorter = typeof days === 'number' && (limits.token_max_days === null || days < limits.token_max_days);
    if (shorter && !(await confirmAction(t('org.sess.confirmTokens', { time: tokenFor(days) }), { confirm: t('org.sess.limitTokens') }))) return;
    setNotice('');
    void action.run(async () => {
      const r = await admin.setSessionLimits(org, change);
      if (r.tokens_shortened) setNotice(plural(r.tokens_shortened, 'org.sess.shortened.one', 'org.sess.shortened.other'));
      await reload();
      saved.mark(field);
    });
  };
  return (
    <>
      <SettingRow
        id={`${uid}-session-idle`}
        label={t('sec.idle.label')}
        description={t('sec.idle.desc')}
        info={t('org.sess.intro')}
        control={
          <>
            <SavedMark show={saved.saved === 'idle'} />
            <select
              id={`${uid}-session-idle`}
              aria-describedby={`${uid}-session-idle-desc`}
              value={String(limits.idle_hours)}
              disabled={action.busy}
              onChange={(e) => void choose({ idle_hours: Number(e.target.value) }, 'idle')}
            >
              {SESSION_IDLE_CHOICES.map((h) => (
                <option key={h} value={h}>
                  {h < 24 ? plural(h, 'org.sess.hours.one', 'org.sess.hours.other') : plural(h / 24, 'org.keep.days.one', 'org.keep.days.other')}
                </option>
              ))}
            </select>
          </>
        }
      />
      <SettingRow
        id={`${uid}-token-max`}
        label={t('sec.tokens.label')}
        description={t('sec.tokens.desc')}
        control={
          <>
            <SavedMark show={saved.saved === 'tokens'} />
            <select
              id={`${uid}-token-max`}
              aria-describedby={`${uid}-token-max-desc`}
              value={limits.token_max_days === null ? '' : String(limits.token_max_days)}
              disabled={action.busy}
              onChange={(e) => void choose({ token_max_days: e.target.value === '' ? null : Number(e.target.value) }, 'tokens')}
            >
              {TOKEN_MAX_CHOICES.map((d) => (
                <option key={String(d)} value={d === null ? '' : String(d)}>
                  {d === null ? t('org.sess.noLimit') : tokenFor(d)}
                </option>
              ))}
            </select>
          </>
        }
      >
        {notice && <p className="muted small">{notice}</p>}
        <ErrorText>{action.error}</ErrorText>
      </SettingRow>
    </>
  );
}

/** A token's longest life in words: 30 days, 90 days, 1 year. */
function tokenFor(days: number): string {
  return days % 365 === 0 ? plural(days / 365, 'org.keep.years.one', 'org.keep.years.other') : plural(days, 'org.keep.days.one', 'org.keep.days.other');
}

/**
 * How long the organization keeps what its people asked and did: the
 * assistant's conversations (with their evidence and files), the query log
 * and the activity log. Each change applies at the next hourly sweep.
 */
export function RetentionSetting({ org, retention, reload }: { org: string; retention: Retention; reload: () => Promise<void> | void }) {
  const uid = useId();
  const action = useAction();
  const saved = useSavedMark();
  const kinds = Object.keys(RETENTION_CHOICES) as (keyof Retention)[];
  const choose = async (kind: keyof Retention, value: number | null) => {
    // Shorter than now deletes what is older at the next sweep, for good: said before.
    const now = retention[kind];
    if (value !== null && (now === null || value < now) && !(await confirmAction(t('org.keep.confirmShorter', { what: t(`org.keep.what.${kind}` as MessageKey), time: keepFor(value) }), { confirm: t('org.keep.shorten'), danger: true }))) {
      return;
    }
    void action.run(async () => {
      await admin.setRetention(org, { [kind]: value });
      await reload();
      saved.mark(kind);
    });
  };
  return (
    <SettingsSection title={t('org.keep.title')} description={t('sec.keep.desc')} info={`${t('org.keep.intro')} ${t('org.keep.hint')}`}>
      {kinds.map((kind, i) => (
        <SettingRow
          key={kind}
          id={`${uid}-keep-${kind}`}
          label={t(`org.keep.${kind}` as MessageKey)}
          description={kind === 'conversations' ? t('sec.keep.conversations.desc') : undefined}
          control={
            <>
              <SavedMark show={saved.saved === kind} />
              <select
                id={`${uid}-keep-${kind}`}
                {...(kind === 'conversations' ? { 'aria-describedby': `${uid}-keep-conversations-desc` } : {})}
                value={retention[kind] === null ? '' : String(retention[kind])}
                disabled={action.busy}
                onChange={(e) => void choose(kind, e.target.value === '' ? null : Number(e.target.value))}
              >
                {RETENTION_CHOICES[kind].map((v) => (
                  <option key={String(v)} value={v === null ? '' : String(v)}>
                    {v === null ? t('org.keep.always') : keepFor(v)}
                  </option>
                ))}
              </select>
            </>
          }
        >
          {i === kinds.length - 1 && <ErrorText>{action.error}</ErrorText>}
        </SettingRow>
      ))}
    </SettingsSection>
  );
}

/** A length in days as people say it: 30 days, 6 months, 1 year, 5 years. */
function keepFor(days: number): string {
  if (days % 365 === 0) return plural(days / 365, 'org.keep.years.one', 'org.keep.years.other');
  if (days % 30 === 0 && days < 365) return plural(days / 30, 'org.keep.months.one', 'org.keep.months.other');
  return plural(days, 'org.keep.days.one', 'org.keep.days.other');
}

/**
 * Email domains scheduled deliveries may go to outside the teams. None: members
 * only. Taking a domain out stops its addresses getting deliveries; they stay
 * listed, and get them again if it comes back.
 */
export function DeliveryDomainsSetting({ org, domains, outside, reload }: { org: string; domains: string[]; outside: number; reload: () => Promise<void> | void }) {
  const uid = useId();
  const action = useAction();
  const [text, setText] = useState(domains.join(', '));
  const [saved, setSaved] = useState(false);
  const save = (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    void action.run(async () => {
      setText((await admin.setDeliveryDomains(org, text)).domains.join(', '));
      setSaved(true);
      await reload();
    });
  };
  return (
    <SettingsSection title={t('org.outside.title')} description={t('sec.outside.desc')} info={t('org.outside.intro')}>
      <SettingRow
        id={`${uid}-outside-domains`}
        label={t('org.outside.domains')}
        description={domains.length ? plural(outside, 'org.outside.count.one', 'org.outside.count.other') : t('org.outside.none')}
        control={
          <form className="row" onSubmit={save}>
            {saved && <span className="muted small">{t('org.outside.saved')}</span>}
            <input
              id={`${uid}-outside-domains`}
              className="set-input wide"
              aria-describedby={`${uid}-outside-domains-desc`}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setSaved(false);
              }}
              placeholder="example.com, partner.org"
              spellCheck={false}
              autoCapitalize="none"
            />
            <button type="submit" className="btn btn-small" disabled={action.busy}>
              {t('org.outside.save')}
            </button>
          </form>
        }
      >
        <ErrorText>{action.error}</ErrorText>
      </SettingRow>
    </SettingsSection>
  );
}

/** An organization: its admins and its teams. */
/** The organization's settings by subject, as the team's are. */
const ORG_TABS: { tab: OrgTab; icon: LucideIcon }[] = [
  { tab: 'general', icon: Users },
  { tab: 'assistant', icon: Sparkles },
  { tab: 'security', icon: ShieldCheck },
  { tab: 'privacy', icon: Archive },
  { tab: 'appearance', icon: Palette },
  { tab: 'activity', icon: History },
];
/** A row of the organization's admins: one of them, or an invitation pending. */
type AdminRow = { kind: 'admin'; a: OrganizationAdmin['admins'][number] } | { kind: 'invite'; inv: Invitation };
type OrgTab = 'general' | 'assistant' | 'security' | 'privacy' | 'appearance' | 'activity';

export function AdminOrganization({ org, onChanged }: { org: string; onChanged: () => Promise<void> }) {
  const uid = useId();
  const { query } = useLocation();
  const asked = query.get('tab');
  const tab: OrgTab = ORG_TABS.some((x) => x.tab === asked) ? (asked as OrgTab) : 'general';
  const { data, error, reload } = useLoad(() => admin.organization(org), [org]);
  useTabTitle(data ? `${data.name} · ${t(`org.tab.${tab}` as MessageKey)}` : null);
  const orgAudit = useCallback((before?: number, filters?: AuditFilters) => admin.organizationAudit(org, before, filters), [org]);
  const orgAuditCsv = useCallback((filters: AuditFilters) => admin.organizationAuditCsv(org, filters), [org]);
  const [email, setEmail] = useState('');
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [teamName, setTeamName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string; newId: string } | null>(null);
  const action = useAction();

  if (!data) return error ? <LoadFailed error={error} retry={reload} /> : <PageLoading />;

  const invite = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      setDelivery(await admin.inviteAdmin(org, email));
      setEmail('');
      await reload();
    });
  };

  const createTeam = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await admin.createTeam(org, teamName);
      setTeamName('');
      await reload();
      await onChanged();
    });
  };

  const saveRename = (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    void action.run(async () => {
      await admin.renameTeam(org, editing.id, { name: editing.name, ...(editing.newId !== editing.id ? { id: editing.newId } : {}) });
      setEditing(null);
      await reload();
      await onChanged();
    });
  };

  return (
    <section className="page settings-page">
      <Breadcrumbs items={[{ label: t('admin.title'), href: '/admin' }, { label: data.name, href: `/admin/o/${org}` }, { label: t(`org.tab.${tab}` as MessageKey) }]} />
      {/* The section is the title; the organization is in the trail above. */}
      <div className="page-head">
        <div>
          <h1>{t(`org.tab.${tab}` as MessageKey)}</h1>
        </div>
      </div>
      {error && <StaleNotice error={error} retry={reload} />}
      <ErrorText>{action.error}</ErrorText>

      <div className="settings-frame">
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t('org.sections')}>
          <div className="nav-group">
            {ORG_TABS.map(({ tab: key, icon }) => (
              <Link key={key} href={`/admin/o/${org}${key === 'general' ? '' : `?tab=${key}`}`} className="nav-item" aria-current={tab === key ? 'page' : undefined}>
                <Icon icon={icon} />
                <span className="nav-text">{t(`org.tab.${key}` as MessageKey)}</span>
              </Link>
            ))}
          </div>
        </nav>
        <div className="settings-body">
      {tab === 'general' && (
      <>
      <SettingsSection wide title={t('org.teams')} description={t('org.leadsHint')}>
        {data.teams.length === 0 && (
          <div className="set-row">
            <p className="muted">{t('org.noTeams')}</p>
          </div>
        )}
        {data.teams.length > 0 && (
          <ListTable
            label={t('org.teams')}
            rows={data.teams}
            rowKey={(team) => team.id}
            columns={[
              {
                key: 'team',
                kind: 'name',
                width: 'minmax(200px, 1.2fr)',
                title: t('team.group.team'),
                cell: (team) => (
                  <Link className="lt-title" href={`/admin/t/${data.id}/${team.id}`}>
                    {team.name}
                  </Link>
                ),
              },
              { key: 'people', kind: 'text', width: 'minmax(0, 0.5fr)', title: t('team.group.people'), cell: (team) => String(team.members) },
              { key: 'leads', kind: 'text', width: 'minmax(0, 2fr)', title: t('org.col.leads'), cell: (team) => team.leads.join(', ') || t('org.noLeads') },
              {
                key: 'actions',
                kind: 'controls',
                width: 'max-content',
                title: t('common.actions'),
                quietTitle: true,
                cell: (team) => (
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => setEditing({ id: team.id, name: team.name, newId: team.id })}>
                    {t('org.rename')}
                  </button>
                ),
              },
            ]}
            // A team's new name and address, written under it.
            detail={(team) =>
              editing?.id === team.id ? (
                <form className="row" onSubmit={saveRename}>
                  <label className="field grow">
                    <span>{t('org.teamName')}</span>
                    <input required value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} autoFocus />
                  </label>
                  <label className="field">
                    <span>{t('org.teamId')}</span>
                    <input
                      required
                      pattern="[a-z0-9]+(-[a-z0-9]+)*"
                      value={editing.newId}
                      onChange={(e) => setEditing({ ...editing, newId: e.target.value })}
                      aria-describedby={`${uid}-team-id-hint`}
                    />
                  </label>
                  <button type="submit" className="btn btn-primary field-button" disabled={action.busy}>
                    {t('common.save')}
                  </button>
                  <button type="button" className="btn btn-ghost field-button" onClick={() => setEditing(null)}>
                    {t('common.cancel')}
                  </button>
                  <p id={`${uid}-team-id-hint`} className="muted small full">
                    {t('org.teamIdHint')}
                  </p>
                </form>
              ) : null
            }
          />
        )}
        <SettingRow
          id={`${uid}-team-new`}
          label={t('org.newTeam')}
          control={
            <form className="row" onSubmit={createTeam}>
              <input id={`${uid}-team-new`} className="set-input" required maxLength={120} value={teamName} onChange={(e) => setTeamName(e.target.value)} />
              <button type="submit" className="btn btn-small btn-primary" disabled={action.busy}>
                {t('common.create')}
              </button>
            </form>
          }
        />
      </SettingsSection>

      <SettingsSection wide title={t('org.admins')}>
        <ListTable<AdminRow>
          label={t('org.admins')}
          rows={[...data.admins.map((a) => ({ kind: 'admin' as const, a })), ...data.invitations.map((inv) => ({ kind: 'invite' as const, inv }))]}
          rowKey={(r) => (r.kind === 'admin' ? r.a.email : `invitation-${r.inv.id}`)}
          rowClass={(r) => (r.kind === 'invite' ? 'is-invite' : undefined)}
          columns={[
            {
              key: 'person',
              kind: 'name',
              width: 'minmax(200px, 1fr)',
              title: t('admin.people.person'),
              cell: (r) => (r.kind === 'admin' ? (
                <>
                  <span className="lt-title">{r.a.name}</span>
                  <span className="lt-sub">{r.a.email}</span>
                </>
              ) : (
                <InvitationName invitation={r.inv} />
              )),
            },
            {
              key: 'actions',
              kind: 'controls',
              width: 'max-content',
              title: t('common.actions'),
              quietTitle: true,
              cell: (r) =>
                r.kind === 'admin' ? (
                  <button
                    type="button"
                    className="btn btn-small btn-ghost btn-danger-quiet"
                    disabled={action.busy}
                    aria-label={`${t('common.remove')} ${r.a.name}`}
                    onClick={() => {
                      void action.confirmRun(t('org.confirmRemoveAdmin', { name: r.a.name, organization: data.name }), { danger: true, confirm: t('common.remove') }, async () => {
                        await admin.removeAdmin(org, r.a.email);
                        await reload();
                        await onChanged();
                      });
                    }}
                  >
                    {t('common.remove')}
                  </button>
                ) : (
                  <InvitationActions
                    busy={action.busy}
                    mail={data.mail}
                    onRenew={() =>
                      void action.run(async () => {
                        setDelivery(await admin.renewAdminInvitation(org, r.inv.id));
                        await reload();
                      })
                    }
                    onWithdraw={() =>
                      void action.run(async () => {
                        await admin.withdrawAdminInvitation(org, r.inv.id);
                        await reload();
                      })
                    }
                  />
                ),
            },
          ]}
        />
        <SettingRow
          id={`${uid}-admin-invite`}
          label={t('org.inviteAdmin')}
          control={
            <form className="row" onSubmit={invite}>
              <input id={`${uid}-admin-invite`} className="set-input wide" type="email" required placeholder={t('common.emailPlaceholder')} value={email} onChange={(e) => setEmail(e.target.value)} />
              <button type="submit" className="btn btn-small btn-primary" disabled={action.busy}>
                {data.mail ? t('invite.send') : t('invite.createLink')}
              </button>
            </form>
          }
        >
          {delivery && <DeliveryNote delivery={delivery} onClose={() => setDelivery(null)} />}
        </SettingRow>
      </SettingsSection>
      </>
      )}
      {tab === 'assistant' && <AssistantSettings org={org} />}
      {tab === 'security' && (
        <>
          <SettingsSection title={t('sec.access.title')}>
            <TwoFactorRow org={org} required={data.require_two_factor ?? false} reload={reload} />
            {data.sessions && <SessionLimitRows org={org} limits={data.sessions} reload={reload} />}
          </SettingsSection>
          <DomainsSetting org={org} domains={data.domains ?? []} canByHand={data.can_verify_by_hand ?? false} reload={reload} />
          <SettingsSection title={t('sec.sso.title')}>
            <SsoSetting org={org} sso={data.sso} redirectUri={data.sso_redirect_uri} serviceProvider={data.sso_service_provider} teams={data.teams.map((x) => ({ id: x.id, name: x.name }))} reload={reload} />
            {data.scim && <ScimSetting org={org} scim={data.scim} reload={reload} />}
          </SettingsSection>
          <SettingsSection title={t('sec.share.title')}>
            <ShareLinksRow org={org} enabled={data.share_links} active={data.active_share_links} reload={reload} />
            <ChannelsRow org={org} allowed={data.channels} reload={reload} />
          </SettingsSection>
        </>
      )}
      {tab === 'privacy' && (
        <>
          {data.retention && <RetentionSetting org={org} retention={data.retention} reload={reload} />}
          <SettingsSection title={t('org.usageNames.section')}>
            <ReaderNamesRow org={org} on={data.usage_names ?? false} reload={reload} />
          </SettingsSection>
          <DeliveryDomainsSetting org={org} domains={data.delivery_domains} outside={data.outside_recipients} reload={reload} />
        </>
      )}
      {tab === 'appearance' && <DesignSystemsSetting org={org} systems={data.design_systems} themes={data.plugin_themes ?? []} reload={reload} />}
      {tab === 'activity' && (
        <>
          <AuditLog load={orgAudit} csv={orgAuditCsv} showTeam />
          <AuditSinkSetting org={org} />
        </>
      )}
        </div>
      </div>
      </div>
    </section>
  );
}
