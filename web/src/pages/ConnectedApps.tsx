import { useCallback, useEffect, useState } from 'react';
import { Plug, Unplug } from 'lucide-react';
import { errorText, oauthApi, type ConnectedApp } from '../api';
import { relativeTime, t } from '../i18n';
import { ErrorText, formatDate, Icon, Notice, useAction } from '../ui';

/**
 * The AI clients the person connected to their account with OAuth (a hosted assistant, a desktop or command-line
 * one), each for one of their teams: since when, when it was last used, and a way to end it. Ended, its tokens stop
 * at once; one unused for 30 days ends by itself.
 */
export function ConnectedAppsSection() {
  const [apps, setApps] = useState<ConnectedApp[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const action = useAction();

  const load = useCallback(
    () =>
      oauthApi.apps().then(
        (r) => setApps(r.apps),
        (err: unknown) => setLoadError(errorText(err)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const disconnect = (app: ConnectedApp) =>
    void action.confirmRun(t('oauth.apps.confirm', { client: app.client, team: app.team_name }), { danger: true, confirm: t('oauth.apps.disconnect') }, async () => {
      await oauthApi.disconnect(app.id);
      setNotice(t('oauth.apps.disconnected', { client: app.client }));
      await load();
    });

  return (
    <section className="panel stack">
      <h2 className="row">
        <Icon icon={Plug} />
        {t('oauth.apps.title')}
      </h2>
      <p className="muted">{t('oauth.apps.intro')}</p>
      <ErrorText>{loadError || action.error}</ErrorText>
      {notice && (
        <Notice tone="good" onClose={() => setNotice('')}>
          <p>{notice}</p>
        </Notice>
      )}
      {apps &&
        (apps.length === 0 ? (
          <p className="muted small">{t('oauth.apps.none')}</p>
        ) : (
          <ul className="token-list" aria-label={t('oauth.apps.title')}>
            {apps.map((a) => (
              <li key={a.id}>
                <div className="stack-tight">
                  <strong>{a.client}</strong>
                  <span className="muted small">
                    {[
                      t('oauth.apps.team', { team: a.team_name }),
                      a.last_used_at ? t('sessions.lastUsed', { when: relativeTime(a.last_used_at) }) : null,
                      t('oauth.apps.since', { date: formatDate(a.created_at) }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} onClick={() => disconnect(a)} aria-label={t('oauth.apps.disconnectLabel', { client: a.client })}>
                  <Icon icon={Unplug} />
                  {t('oauth.apps.disconnect')}
                </button>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}
