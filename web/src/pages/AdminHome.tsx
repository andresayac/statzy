import { useEffect, useState, type FormEvent } from 'react';
import { admin, type Me } from '../api';
import { t } from '../i18n';
import { Link, useNavigate } from '../router';
import { CopyButton, ErrorText, formatDate, ListTable, Notice, SettingsSection, useAction, useLoad, WarnTag, LoadFailed, StaleNotice } from '../ui';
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
          <SettingsSection wide title={t('admin.teams')}>
            <ListTable
              label={t('admin.teams')}
              rows={scope.teams}
              rowKey={(team) => team.id}
              columns={[
                { key: 'team', kind: 'name', width: 'minmax(200px, 1fr)', title: t('team.group.team'), cell: (team) => <Link className="lt-title" href={`/admin/t/${team.id}`}>{team.name}</Link> },
                { key: 'org', kind: 'text', width: 'minmax(0, 2fr)', title: t('admin.col.organization'), cell: (team) => team.organization },
              ]}
            />
          </SettingsSection>
        )}
        {scope.installation && <Installation />}
        {scope.installation && <PluginsSetting />}
        {!scope.installation && scope.organizations.length > 0 && (
          <SettingsSection wide title={t('admin.organizations')}>
            <ListTable
              label={t('admin.organizations')}
              rows={scope.organizations}
              rowKey={(o) => o.id}
              columns={[{ key: 'org', kind: 'name', title: t('admin.col.organization'), cell: (o) => <Link className="lt-title" href={`/admin/o/${o.id}`}>{o.name}</Link> }]}
            />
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

  if (!data) return error ? <LoadFailed error={error} retry={reload} /> : <p className="muted">{t('app.loading')}</p>;

  return (
    <>
      {error && <StaleNotice error={error} retry={reload} />}
      <SettingsSection
        wide
        title={t('admin.organizations')}
        action={
          creating ? undefined : (
            <button type="button" className="btn btn-small btn-primary" onClick={() => setCreating(true)}>
              {t('admin.newOrg')}
            </button>
          )
        }
      >
        {data.organizations.length > 0 && (
          <ListTable
            label={t('admin.organizations')}
            rows={data.organizations}
            rowKey={(o) => o.id}
            columns={[
              { key: 'org', kind: 'name', width: 'minmax(200px, 1fr)', title: t('admin.col.organization'), cell: (o) => <Link className="lt-title" href={`/admin/o/${o.id}`}>{o.name}</Link> },
              { key: 'teams', kind: 'text', width: 'minmax(0, 0.5fr)', title: t('org.teams'), cell: (o) => String(o.teams) },
              { key: 'admins', kind: 'text', width: 'minmax(0, 2fr)', title: t('org.admins'), cell: (o) => o.admins.join(', ') || t('admin.noAdmins') },
            ]}
          />
        )}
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

      <SettingsSection wide title={t('admin.people')} description={data.mail ? undefined : t('admin.mailOff')}>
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
        {data.people.length > 0 && (
          <ListTable
            label={t('admin.people')}
            rows={data.people}
            rowKey={(p) => p.email}
            columns={[
              {
                key: 'person',
                kind: 'name',
                width: 'minmax(200px, 1.2fr)',
                title: t('admin.people.person'),
                cell: (p) => (
                  <>
                    <span className="lt-title">
                      {p.name}
                      {p.deactivated ? <WarnTag>{t('admin.people.deactivated')}</WarnTag> : !p.active && <WarnTag>{t('admin.people.noPassword')}</WarnTag>}
                    </span>
                    <span className="lt-sub">{p.email}</span>
                  </>
                ),
              },
              {
                key: 'access',
                kind: 'text',
                width: 'minmax(min-content, 1fr)',
                title: t('admin.people.access'),
                cell: (p) =>
                  p.installation_admin || p.admin_of.length ? (
                    <span className="lt-tags">
                      {p.installation_admin && <span className="tag accent">{t('admin.people.installationAdmin')}</span>}
                      {p.admin_of.map((o) => (
                        <span key={o} className="tag">
                          {t('admin.people.adminOf', { org: o })}
                        </span>
                      ))}
                    </span>
                  ) : null,
              },
              { key: 'teams', kind: 'text', width: 'minmax(0, 1.4fr)', title: t('org.teams'), cell: (p) => p.teams.join(', ') || null },
              {
                key: 'actions',
                kind: 'controls',
                width: 'max-content',
                title: t('common.actions'),
                quietTitle: true,
                cell: (p) => (
                  <button type="button" className="btn btn-small" disabled={reset.busy} onClick={() => void reset.run(async () => setLink(await admin.resetLink(p.email)))}>
                    {t('admin.resetLink')}
                  </button>
                ),
              },
            ]}
          />
        )}
      </SettingsSection>
    </>
  );
}
