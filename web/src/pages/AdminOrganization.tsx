import { useCallback, useState, type FormEvent } from 'react';
import { admin, RETENTION_CHOICES, SESSION_IDLE_CHOICES, TOKEN_MAX_CHOICES, type Delivery, type Retention, type SessionLimits } from '../api';
import { plural, t, type MessageKey } from '../i18n';
import { Link, useLocation } from '../router';
import { useTabTitle } from '../tabs';
import { Breadcrumbs, DeliveryNote, ErrorText, Icon, SavedMark, useAction, useLoad, useSavedMark, confirmAction, PageLoading, SectionIntro, SettingRow, SettingsSection, Switch } from '../ui';
import { Archive, History, Palette, ShieldCheck, Sparkles, Users, type LucideIcon } from 'lucide-react';
import { PendingInvitations } from './AdminTeam';
import { AssistantSettings } from './AdminAssistant';
import { AuditLog } from './AdminAudit';
import { DesignSystemsSetting } from './AdminDesignSystems';
import { SsoSetting } from './AdminSso';
import { DomainsSetting } from './AdminDomains';
import { ScimSetting } from './AdminScim';

/** Share links on or off for every team of the organization; while off, the links that exist stop working (asked first). */
function ShareLinksRow({ org, enabled, active, reload }: { org: string; enabled: boolean; active: number; reload: () => Promise<void> | void }) {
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
      id="share-links"
      label={t('org.share.title')}
      description={`${t('sec.share.desc')} ${plural(active, 'org.share.active.one', 'org.share.active.other')}.`}
      info={t('org.share.intro')}
      control={<Switch id="share-links" checked={enabled} disabled={action.busy} describedBy="share-links-desc" onChange={() => void toggle()} />}
    >
      <ErrorText>{action.error}</ErrorText>
    </SettingRow>
  );
}

/** Two-step sign-in required of the organization's members who sign in with a password: they set it up at their next sign-in. */
function TwoFactorRow({ org, required, reload }: { org: string; required: boolean; reload: () => Promise<void> | void }) {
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
      id="two-factor"
      label={t('org.tf.title')}
      description={t('sec.tf.desc')}
      info={t('org.tf.intro')}
      control={<Switch id="two-factor" checked={required} disabled={action.busy} describedBy="two-factor-desc" onChange={() => void toggle()} />}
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
        id="session-idle"
        label={t('sec.idle.label')}
        description={t('sec.idle.desc')}
        info={t('org.sess.intro')}
        control={
          <>
            <SavedMark show={saved.saved === 'idle'} />
            <select
              id="session-idle"
              aria-describedby="session-idle-desc"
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
        id="token-max"
        label={t('sec.tokens.label')}
        description={t('sec.tokens.desc')}
        control={
          <>
            <SavedMark show={saved.saved === 'tokens'} />
            <select
              id="token-max"
              aria-describedby="token-max-desc"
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
    <div className="panel">
      <h2>{t('org.keep.title')}</h2>
      <p className="muted">{t('org.keep.intro')}</p>
      <div className="stack-tight keep-fields">
        {kinds.map((kind) => (
          <label key={kind} className="field inline">
            <span>{t(`org.keep.${kind}` as MessageKey)}</span>
            <select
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
            <SavedMark show={saved.saved === kind} />
          </label>
        ))}
      </div>
      <p className="muted small">{t('org.keep.hint')}</p>
      <ErrorText>{action.error}</ErrorText>
    </div>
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
    <div className="panel">
      <h2>{t('org.outside.title')}</h2>
      <SectionIntro text={t('org.outside.intro')} />
      <form className="stack" onSubmit={save}>
        <label className="field">
          <span>{t('org.outside.domains')}</span>
          <input
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setSaved(false);
            }}
            placeholder="example.com, partner.org"
            spellCheck={false}
            autoCapitalize="none"
          />
        </label>
        <span className="muted small">{domains.length ? plural(outside, 'org.outside.count.one', 'org.outside.count.other') : t('org.outside.none')}</span>
        <div className="row">
          <button type="submit" className="btn btn-small" disabled={action.busy}>
            {t('org.outside.save')}
          </button>
          {saved && <span className="muted small">{t('org.outside.saved')}</span>}
        </div>
      </form>
      <ErrorText>{action.error}</ErrorText>
    </div>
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
type OrgTab = 'general' | 'assistant' | 'security' | 'privacy' | 'appearance' | 'activity';

export function AdminOrganization({ org, onChanged }: { org: string; onChanged: () => Promise<void> }) {
  const { query } = useLocation();
  const asked = query.get('tab');
  const tab: OrgTab = ORG_TABS.some((x) => x.tab === asked) ? (asked as OrgTab) : 'general';
  const { data, error, reload } = useLoad(() => admin.organization(org), [org]);
  useTabTitle(data ? `${data.name} · ${t(`org.tab.${tab}` as MessageKey)}` : null);
  const orgAudit = useCallback((before?: number) => admin.organizationAudit(org, before), [org]);
  const [email, setEmail] = useState('');
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [teamName, setTeamName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string; newId: string } | null>(null);
  const action = useAction();

  if (error) return <div className="empty">{error}</div>;
  if (!data) return <PageLoading />;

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
      <div className="panel">
        <h2>{t('org.teams')}</h2>
        {data.teams.length === 0 ? (
          <p className="muted">{t('org.noTeams')}</p>
        ) : (
          <ul className="link-list">
            {data.teams.map((team) =>
              editing?.id === team.id ? (
                <li key={team.id}>
                  <form className="row grow" onSubmit={saveRename}>
                    <label className="field grow">
                      <span>{t('org.teamName')}</span>
                      <input required value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                    </label>
                    <label className="field">
                      <span>{t('org.teamId')}</span>
                      <input
                        required
                        pattern="[a-z0-9]+(-[a-z0-9]+)*"
                        value={editing.newId}
                        onChange={(e) => setEditing({ ...editing, newId: e.target.value })}
                        aria-describedby="team-id-hint"
                      />
                    </label>
                    <button type="submit" className="btn btn-primary field-button" disabled={action.busy}>
                      {t('common.save')}
                    </button>
                    <button type="button" className="btn btn-ghost field-button" onClick={() => setEditing(null)}>
                      {t('common.cancel')}
                    </button>
                    <p id="team-id-hint" className="muted small full">
                      {t('org.teamIdHint')}
                    </p>
                  </form>
                </li>
              ) : (
                <li key={team.id}>
                  <Link href={`/admin/t/${data.id}/${team.id}`}>{team.name}</Link>
                  <span className="muted small">
                    {t('org.teamMeta', { members: team.members, leads: team.leads.join(', ') || t('org.noLeads') })}
                  </span>
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => setEditing({ id: team.id, name: team.name, newId: team.id })}>
                    {t('org.rename')}
                  </button>
                </li>
              ),
            )}
          </ul>
        )}
        <form className="row" onSubmit={createTeam}>
          <label className="field grow">
            <span>{t('org.newTeam')}</span>
            <input required maxLength={120} value={teamName} onChange={(e) => setTeamName(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-primary field-button" disabled={action.busy}>
            {t('common.create')}
          </button>
        </form>
        <p className="muted small">{t('org.leadsHint')}</p>
      </div>

      <div className="panel">
        <h2>{t('org.admins')}</h2>
        <ul className="link-list">
          {data.admins.map((a) => (
            <li key={a.email}>
              <span>
                <strong>{a.name}</strong> <span className="muted small">{a.email}</span>
              </span>
              <button
                type="button"
                className="btn btn-small btn-ghost btn-danger-quiet"
                disabled={action.busy}
                aria-label={`${t('common.remove')} ${a.name}`}
                onClick={async () => {
                  if (!(await confirmAction(t('org.confirmRemoveAdmin', { name: a.name, organization: data.name }), { danger: true, confirm: t('common.remove') }))) return;
                  void action.run(async () => {
                    await admin.removeAdmin(org, a.email);
                    await reload();
                    await onChanged();
                  });
                }}
              >
                {t('common.remove')}
              </button>
            </li>
          ))}
        </ul>
        {delivery && <DeliveryNote delivery={delivery} onClose={() => setDelivery(null)} />}
        <form className="row" onSubmit={invite}>
          <label className="field grow">
            <span>{t('org.inviteAdmin')}</span>
            <input type="email" required placeholder={t('common.emailPlaceholder')} value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-primary field-button" disabled={action.busy}>
            {data.mail ? t('invite.send') : t('invite.createLink')}
          </button>
        </form>
        <PendingInvitations
          invitations={data.invitations}
          busy={action.busy}
          onRenew={(id) => void action.run(async () => {
            setDelivery(await admin.renewAdminInvitation(org, id));
            await reload();
          })}
          onWithdraw={(id) => void action.run(async () => {
            await admin.withdrawAdminInvitation(org, id);
            await reload();
          })}
          mail={data.mail}
        />
      </div>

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
          </SettingsSection>
        </>
      )}
      {tab === 'privacy' && (
        <>
          {data.retention && <RetentionSetting org={org} retention={data.retention} reload={reload} />}
          <DeliveryDomainsSetting org={org} domains={data.delivery_domains} outside={data.outside_recipients} reload={reload} />
        </>
      )}
      {tab === 'appearance' && <DesignSystemsSetting org={org} systems={data.design_systems} themes={data.plugin_themes ?? []} reload={reload} />}
      {tab === 'activity' && <AuditLog load={orgAudit} showTeam title={t('audit.title')} />}
        </div>
      </div>
      </div>
    </section>
  );
}
