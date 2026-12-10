import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { account, errorText, type TwoFactorSetup } from '../api';
import { t } from '../i18n';
import { CopyButton, ErrorText } from '../ui';

/**
 * Two-step sign-in where a person signs in: the code box, setting it up with
 * an authenticator app, the recovery codes, and the card that asks for the
 * code after the password. In its own module so the sign-in page does not
 * carry the security page.
 */

/**
 * Two-step sign-in in the web app: the code after the password, setting it
 * up (a QR code to scan with an authenticator app, then the code it shows),
 * the recovery codes shown once, and the person's own page to turn it on,
 * renew those codes or turn it off.
 */

const qrSource = (svg: string) => `data:image/svg+xml;base64,${btoa(svg)}`;

/** A code field: six digits from the app, or a recovery code. */
export function CodeField({ value, onChange, recovery = true }: { value: string; onChange: (v: string) => void; recovery?: boolean }) {
  return (
    <label className="field">
      <span>{t(recovery ? 'tf.code' : 'tf.codeApp')}</span>
      <input
        className="tf-code"
        autoComplete="one-time-code"
        inputMode={recovery ? 'text' : 'numeric'}
        spellCheck={false}
        maxLength={recovery ? 20 : 8}
        required
        autoFocus
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** The recovery codes, shown once: to copy or save before going on. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join('\n');
  const save = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/plain' }));
    a.download = 'recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="stack tf-recovery">
      <p>{t('tf.recovery.intro')}</p>
      <ol className="tf-codes">
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ol>
      <div className="row">
        <CopyButton text={text} label={t('tf.recovery.copy')} />
        <button type="button" className="btn btn-small" onClick={save}>
          {t('tf.recovery.save')}
        </button>
      </div>
      <p className="muted small">{t('tf.recovery.once')}</p>
      <div>
        <button type="button" className="btn btn-primary" onClick={onDone}>
          {t('tf.recovery.done')}
        </button>
      </div>
    </div>
  );
}

/**
 * Setting it up: the secret to scan (and to type, for an app on this
 * computer), then the code it shows. For a sign-in that requires it the
 * calls carry the sign-in's ticket; signed in, they are the person's own.
 */
export function TwoFactorEnroll(props: {
  start: () => Promise<TwoFactorSetup>;
  confirm: (code: string) => Promise<{ recovery_codes: string[] }>;
  onDone: () => void | Promise<void>;
  onCancel?: () => void;
}) {
  const { start } = props;
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    start().then(setSetup, (err: unknown) => setError(errorText(err, t('app.error'))));
  }, [start]);

  if (codes) return <RecoveryCodes codes={codes} onDone={() => void props.onDone()} />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      setCodes((await props.confirm(code.trim())).recovery_codes);
    } catch (err) {
      setError(errorText(err, t('app.error')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack tf-enroll" onSubmit={(e) => void submit(e)}>
      <p>{t('tf.enroll.scan')}</p>
      {setup ? (
        <div className="tf-qr-row">
          <img className="tf-qr" src={qrSource(setup.qr_svg)} alt={t('tf.enroll.qrAlt')} width={168} height={168} />
          <div className="stack-tight">
            <span className="muted small">{t('tf.enroll.typed')}</span>
            <code className="tf-secret">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
            <div>
              <CopyButton text={setup.secret} label={t('tf.enroll.copySecret')} />
            </div>
          </div>
        </div>
      ) : (
        !error && <p className="muted small">{t('app.loading')}</p>
      )}
      <CodeField value={code} onChange={setCode} recovery={false} />
      <ErrorText small>{error}</ErrorText>
      <div className="row">
        {props.onCancel && (
          <button type="button" className="btn" onClick={props.onCancel} disabled={busy}>
            {t('tf.cancel')}
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy || !setup || !code.trim()}>
          {t('tf.enroll.confirm')}
        </button>
      </div>
    </form>
  );
}

/** The second step of a sign-in whose password was right: a code, or setting it up first where it is required. */
export function SecondStepCard({ step, ticket, onSignedIn, onRestart }: { step: 'code' | 'enroll'; ticket: string; onSignedIn: () => Promise<void>; onRestart: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const start = useCallback(() => account.twoFactorSetup(ticket), [ticket]);
  const confirm = useCallback((c: string) => account.twoFactorConfirm(ticket, c), [ticket]);

  if (step === 'enroll') {
    return (
      <div className="auth-card">
        <h1 className="auth-title">{t('tf.enroll.title')}</h1>
        <p className="auth-lead">{t('tf.enroll.required')}</p>
        <TwoFactorEnroll start={start} confirm={confirm} onDone={onSignedIn} onCancel={onRestart} />
      </div>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await account.twoFactor(ticket, code.trim());
      await onSignedIn();
    } catch (err) {
      setError(errorText(err, t('app.error')));
      setBusy(false);
    }
  };

  return (
    <form className="auth-card" onSubmit={(e) => void submit(e)}>
      <h1 className="auth-title">{t('tf.code.title')}</h1>
      <p className="auth-lead">{t('tf.code.lead')}</p>
      <CodeField value={code} onChange={setCode} />
      <ErrorText>{error}</ErrorText>
      <button type="submit" className="btn btn-primary" disabled={busy || !code.trim()}>
        {busy ? t('login.submitting') : t('tf.code.submit')}
      </button>
      <p className="auth-fine">{t('tf.code.recoveryHint')}</p>
      <button type="button" className="btn btn-ghost btn-small" onClick={onRestart}>
        {t('tf.restart')}
      </button>
    </form>
  );
}
