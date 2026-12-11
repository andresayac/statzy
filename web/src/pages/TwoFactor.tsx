import { AssistantNotes } from './chat/AssistantNotes';
import { ConnectedAppsSection } from './ConnectedApps';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ShieldCheck, TriangleAlert } from 'lucide-react';
import { errorText, security, type TwoFactorStatus } from '../api';
import { t } from '../i18n';
import { ErrorText, formatDate, Icon, Notice } from '../ui';
import { MyAppsSection } from './MyApps';
import { PasswordSection } from './PasswordSection';
import { MyDeliveries } from './MyDeliveries';
import { SessionsSection } from './SessionsSection';
import { CodeField, RecoveryCodes, TwoFactorEnroll } from './TwoFactorSignIn';

/** Asks for a code before something that needs one (new recovery codes, turning it off). */
function CodeConfirm({ label, danger, onSubmit, onCancel }: { label: string; danger?: boolean; onSubmit: (code: string) => Promise<void>; onCancel: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSubmit(code.trim());
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <CodeField value={code} onChange={setCode} />
      <ErrorText small>{error}</ErrorText>
      <div className="row">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          {t('tf.cancel')}
        </button>
        <button type="submit" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy || !code.trim()}>
          {label}
        </button>
      </div>
    </form>
  );
}

/** The person's own page: whether two-step sign-in is on, and turning it on, renewing its recovery codes or turning it off. */
export function SecurityPage() {
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [error, setError] = useState('');
  const [doing, setDoing] = useState<'enroll' | 'recovery' | 'off' | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(
    () =>
      security.status().then(
        (s) => setStatus(s),
        (err: unknown) => setError(errorText(err)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const start = useCallback(() => security.setup(), []);
  const confirm = useCallback((c: string) => security.confirm(c), []);

  const done = () => {
    setDoing(null);
    setCodes(null);
    void load();
  };

  return (
    <div className="page narrow security-page">
      <h1>{t('tf.page.title')}</h1>
      <PasswordSection />
      <section className="panel stack">
        <h2 className="row">
          <Icon icon={ShieldCheck} />
          {t('tf.page.section')}
        </h2>
        <p className="muted">{t('tf.page.intro')}</p>
        <ErrorText>{error}</ErrorText>
        {notice && (
          <Notice tone="good" onClose={() => setNotice('')}>
            <p>{notice}</p>
          </Notice>
        )}
        {!status ? (
          !error && <p className="muted small">{t('app.loading')}</p>
        ) : codes ? (
          <RecoveryCodes codes={codes} onDone={done} />
        ) : doing === 'enroll' ? (
          <TwoFactorEnroll
            start={start}
            confirm={confirm}
            onDone={() => {
              setNotice(t('tf.page.turnedOn'));
              done();
            }}
            onCancel={() => setDoing(null)}
          />
        ) : status.enabled ? (
          <div className="stack">
            <p>
              <span className="tag good">{t('tf.page.on')}</span>{' '}
              <span className="muted small">{status.enabled_at ? t('tf.page.since', { when: formatDate(status.enabled_at) }) : ''}</span>
            </p>
            {/* Few codes left: the warning colour, with its sign. */}
            {status.recovery_left <= 2 ? (
              <p className="small schedule-error">
                <Icon icon={TriangleAlert} />
                <span>{t('tf.page.recoveryLeft', { n: status.recovery_left })}</span>
              </p>
            ) : (
              <p className="small muted">{t('tf.page.recoveryLeft', { n: status.recovery_left })}</p>
            )}
            {doing === 'recovery' ? (
              <CodeConfirm
                label={t('tf.page.newRecovery')}
                onSubmit={async (c) => setCodes((await security.recovery(c)).recovery_codes)}
                onCancel={() => setDoing(null)}
              />
            ) : doing === 'off' ? (
              <CodeConfirm
                label={t('tf.page.turnOff')}
                danger
                onSubmit={async (c) => {
                  await security.off(c);
                  setNotice(t('tf.page.turnedOff'));
                  done();
                }}
                onCancel={() => setDoing(null)}
              />
            ) : (
              <div className="row">
                <button type="button" className="btn" onClick={() => setDoing('recovery')}>
                  {t('tf.page.newRecovery')}
                </button>
                {!status.required && (
                  <button type="button" className="btn btn-danger" onClick={() => setDoing('off')}>
                    {t('tf.page.turnOff')}
                  </button>
                )}
              </div>
            )}
            {status.required && <p className="muted small">{t('tf.page.required')}</p>}
          </div>
        ) : (
          <div className="stack">
            <p>
              <span className="tag">{t('tf.page.off')}</span>
            </p>
            {status.required && (
              <p className="small schedule-error">
                <Icon icon={TriangleAlert} />
                <span>{t('tf.page.requiredOff')}</span>
              </p>
            )}
            <div>
              <button type="button" className="btn btn-primary" onClick={() => setDoing('enroll')}>
                {t('tf.page.turnOn')}
              </button>
            </div>
          </div>
        )}
      </section>
      <SessionsSection />
      <ConnectedAppsSection />
      <MyAppsSection />
      <MyDeliveries />
      {/* What the assistant should know about the person, in the team open now. */}
      <section className="panel stack">
        <AssistantNotes />
      </section>
    </div>
  );
}
