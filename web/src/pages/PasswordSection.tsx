import { useEffect, useId, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { errorText, security } from '../api';
import { t } from '../i18n';
import { ErrorText, Icon, Notice, useAction } from '../ui';
import { MIN_PASSWORD_LENGTH } from '../../../src/shared/limits';


/**
 * Changing one's own password while signed in, with the current one: no need to sign out and ask for a
 * link. Someone who signs in only with the organization's provider has no password here, and is told so.
 */
export function PasswordSection() {
  const uid = useId();
  const [state, setState] = useState<{ has_password: boolean; allowed: boolean } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const [done, setDone] = useState(false);
  const action = useAction();
  const hint = useId();

  useEffect(() => {
    security.password().then(setState, (err: unknown) => setLoadError(errorText(err, t('app.error'))));
  }, []);

  const close = () => {
    setOpen(false);
    setCurrent('');
    setPassword('');
    setRepeat('');
    setMismatch(false);
  };

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (password !== repeat) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    void action.run(async () => {
      await security.changePassword(current, password);
      close();
      setDone(true);
    });
  };

  return (
    <section className="panel stack" aria-labelledby={`${uid}-password-title`}>
      <h2 className="row" id={`${uid}-password-title`}>
        <Icon icon={KeyRound} />
        {t('password.section')}
      </h2>
      <ErrorText>{loadError}</ErrorText>
      {done && (
        <Notice tone="good" onClose={() => setDone(false)}>
          <p>{t('password.changed')}</p>
        </Notice>
      )}
      {!state ? (
        !loadError && <p className="muted small">{t('app.loading')}</p>
      ) : !state.allowed ? (
        <p className="muted">{t(state.has_password ? 'password.ssoOnly' : 'password.none')}</p>
      ) : open ? (
        <form className="stack password-form" onSubmit={send}>
          <label className="field">
            <span>{t('password.current')}</span>
            {/* The form opened at the person's own click: the first field is where they type. */}
            <input type="password" autoComplete="current-password" required autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
          </label>
          <label className="field">
            <span>{t('reset.password')}</span>
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={MIN_PASSWORD_LENGTH}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-describedby={hint}
            />
          </label>
          <label className="field">
            <span>{t('reset.repeat')}</span>
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={MIN_PASSWORD_LENGTH}
              value={repeat}
              onChange={(e) => setRepeat(e.target.value)}
              aria-invalid={mismatch ? true : undefined}
            />
          </label>
          <p id={hint} className="muted small">
            {t('reset.hint', { n: MIN_PASSWORD_LENGTH })} {t('password.effect')}
          </p>
          <ErrorText>{mismatch ? t('reset.mismatch') : action.error}</ErrorText>
          <div className="row">
            <button type="submit" className="btn btn-primary" disabled={action.busy}>
              {action.busy ? t('common.saving') : t('password.change')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={close} disabled={action.busy}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : (
        <div className="stack-tight">
          <p className="muted">{t('password.intro')}</p>
          <div>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setDone(false);
                setOpen(true);
              }}
            >
              {t('password.change')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
