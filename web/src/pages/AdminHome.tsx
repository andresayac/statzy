import { useEffect, useState, type FormEvent } from 'react';
import { admin, type Me } from '../api';
import { t } from '../i18n';
import { Link, useNavigate } from '../router';
import { CopyButton, ErrorText, formatDate, Notice, SettingRow, SettingsSection, useAction, useLoad, WarnTag } from '../ui';
import { PluginsSetting } from './AdminPlugins';

/** Everything a person administers: the installation, organizations and teams. */
export function AdminHome({ me }: { me: Me }) {
  const navigate = useNavigate();
  const scope = me.admin;
  const only = !scope.installation && scope.organizations.length === 0 && scope.teams.length === 1 ? scope.teams[0] : null;

  useEffect(() => {
    if (only) navigate(`/admin/t/${only.id}`, { replace: true });
  }, [only, navigate]);

  if (only) return null;
  if (!scope.installation && !scope.organizations.length && !scope.teams.length) {
    return <div className="empty">{t('admin.nothing')}</div>;
  }

  return (
    <section className="page settings-page">
      <div className="page-head">
        <div>
          <h1>{t('admin.title')}</h1>
        </div>
      </div>
      <div className="settings-body">
        {/* The teams first: where most visits go. The installation's organizations, people and plugins after. */}
        {scope.teams.length > 0 && (
          <SettingsSection title={t('admin.teams')}>
            {scope.teams.map((team) => (
              <SettingRow
                key={team.id}
                id={`home-team-${team.id}`}
                plain
                label={<Link href={`/admin/t/${team.id}`}>{team.name}</Link>}
                description={team.organization}
              />
            ))}
          </SettingsSection>
        )}
        {scope.installation && <Installation />}
        {scope.installation && <PluginsSetting />}
        {!scope.installation && scope.organizations.length > 0 && (
          <SettingsSection title={t('admin.organizations')}>
            {scope.organizations.map((o) => (
              <SettingRow key={o.id} id={`home-org-${o.id}`} plain label={<Link href={`/admin/o/${o.id}`}>{o.name}</Link>} />
            ))}
          </SettingsSection>
        )}
      </div>
    </section>
  );
}

function Installation() {
  const navigate = useNavigate();
  const { data, error, reload } = useLoad(() => admin.installation(), []);
  const [name, setName] = useState('');
  const [id, setId] = useState('');
  // Creating an organization is rare: its form opens from a button.
  const [creating, setCreating] = useState(false);
  const create = useAction();
  const reset = useAction();
  const [link, setLink] = useState<{ email: string; url: string; expires_at: string } | null>(null);

  const add = (e: FormEvent) => {
    e.preventDefault();
    void create.run(async () => {
      const org = await admin.createOrganization(name, id.trim() || undefined);
      setName('');
      setId('');
      await reload();
      navigate(`/admin/o/${org.id}`);
    });
  };

  if (error) return <ErrorText>{error}</ErrorText>;
  if (!data) return <p className="muted">{t('app.loading')}</p>;

  return (
    <>
      <SettingsSection
        title={t('admin.organizations')}
        action={
          creating ? undefined : (
            <button type="button" className="btn btn-small btn-primary" onClick={() => setCreating(true)}>
              {t('admin.newOrg')}
            </button>
          )
        }
      >
        {data.organizations.map((o) => (
          <SettingRow
            key={o.id}
            id={`home-org-${o.id}`}
            plain
            label={<Link href={`/admin/o/${o.id}`}>{o.name}</Link>}
            description={t('admin.orgMeta', { teams: o.teams, admins: o.admins.join(', ') || t('admin.noAdmins') })}
          />
        ))}
        {creating && (
          <div className="set-row">
            <form className="set-extra row" onSubmit={add}>
              <label className="field grow">
                <span>{t('admin.newOrg')}</span>
                {/* Opened by the person's own click: the name is where they type. */}
                <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
              </label>
              <label className="field">
                <span>{t('admin.optionalId')}</span>
                <input maxLength={48} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={id} onChange={(e) => setId(e.target.value)} />
              </label>
              <button type="submit" className="btn btn-primary field-button" disabled={create.busy}>
                {create.busy ? t('common.creating') : t('common.create')}
              </button>
              <button type="button" className="btn btn-ghost field-button" onClick={() => setCreating(false)} disabled={create.busy}>
                {t('common.cancel')}
              </button>
            </form>
          </div>
        )}
        {create.error && (
          <div className="set-row">
            <ErrorText>{create.error}</ErrorText>
          </div>
        )}
      </SettingsSection>

      <SettingsSection title={t('admin.people')} description={data.mail ? undefined : t('admin.mailOff')}>
        {(link || reset.error) && (
          <div className="set-row">
            {link && (
              <Notice>
                <p>{t('admin.resetLink.done', { email: link.email, date: formatDate(link.expires_at) })}</p>
                <div className="code-row">
                  <code>{link.url}</code>
                  <CopyButton text={link.url} />
                </div>
              </Notice>
            )}
            <ErrorText>{reset.error}</ErrorText>
          </div>
        )}
        {data.people.map((p) => (
          <SettingRow
            key={p.email}
            id={`person-${p.email}`}
            plain
            label={p.name}
            description={p.email}
            control={
              <button type="button" className="btn btn-small" disabled={reset.busy} onClick={() => void reset.run(async () => setLink(await admin.resetLink(p.email)))}>
                {t('admin.resetLink')}
              </button>
            }
          >
            {/* What each one may do: under the name, so on a narrow screen nothing covers it. */}
            <div className="chips">
              {p.installation_admin && <span className="tag accent">{t('admin.people.installationAdmin')}</span>}
              {p.admin_of.map((o) => (
                <span key={o} className="tag">
                  {t('admin.people.adminOf', { org: o })}
                </span>
              ))}
              {p.teams.map((team) => (
                <span key={team} className="tag">
                  {team}
                </span>
              ))}
              {p.deactivated ? <WarnTag>{t('admin.people.deactivated')}</WarnTag> : !p.active && <WarnTag>{t('admin.people.noPassword')}</WarnTag>}
            </div>
          </SettingRow>
        ))}
      </SettingsSection>
    </>
  );
}
