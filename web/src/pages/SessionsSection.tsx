import { useCallback, useEffect, useState } from 'react';
import { LogOut, MonitorSmartphone } from 'lucide-react';
import { errorText, security, type OpenSession } from '../api';
import { plural, relativeTime, t } from '../i18n';
import { confirmAction, ErrorText, formatDate, Icon, Notice, useAction } from '../ui';

/**
 * Where the person is signed in: each browser, from which address, since when
 * and when it was last used. They end one they do not recognise, or every
 * one but this. A session unused for a week ends by itself.
 */
export function SessionsSection() {
  const [sessions, setSessions] = useState<OpenSession[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const action = useAction();

  const load = useCallback(
    () =>
      security.sessions().then(
        (r) => setSessions(r.sessions),
        (err: unknown) => setLoadError(errorText(err, t('app.error'))),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const end = async (which: string) => {
    if (which === 'others' && !(await confirmAction(t('sessions.confirmOthers'), { danger: true, confirm: t('sessions.endOthers') }))) return;
    setNotice('');
    void action.run(async () => {
      const { ended } = await security.endSessions(which);
      setNotice(plural(ended, 'sessions.ended.one', 'sessions.ended.other'));
      await load();
    });
  };

  const others = (sessions ?? []).filter((s) => !s.current).length;
  return (
    <section className="panel stack">
      <h2 className="row">
        <Icon icon={MonitorSmartphone} />
        {t('sessions.title')}
      </h2>
      <p className="muted">{t('sessions.intro')}</p>
      <ErrorText>{loadError}</ErrorText>
      {notice && (
        <Notice tone="good" onClose={() => setNotice('')}>
          <p>{notice}</p>
        </Notice>
      )}
      {sessions && (
        <ul className="token-list" aria-label={t('sessions.title')}>
          {sessions.map((s) => (
            <li key={s.id}>
              <div className="stack-tight">
                <div className="row">
                  <strong>{s.device || t('sessions.unknownDevice')}</strong>
                  {s.current && <span className="tag good">{t('sessions.current')}</span>}
                </div>
                <span className="muted small">
                  {[s.address, t('sessions.lastUsed', { when: relativeTime(s.last_seen_at) }), t('sessions.since', { date: formatDate(s.created_at) })].filter(Boolean).join(' · ')}
                </span>
              </div>
              {!s.current && (
                <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} onClick={() => void end(s.id)}>
                  <Icon icon={LogOut} />
                  {t('sessions.end')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {others > 0 && (
        <div className="row">
          <button type="button" className="btn btn-small" disabled={action.busy} onClick={() => void end('others')}>
            <Icon icon={LogOut} />
            {t('sessions.endOthers')}
          </button>
        </div>
      )}
      <ErrorText>{action.error}</ErrorText>
    </section>
  );
}
