import { useState, type FormEvent } from 'react';
import { ApiError, gettingStarted } from '../api';
import { t } from '../i18n';
import { useNavigate } from '../router';
import { ErrorText } from '../ui';
import { AuthFrame } from './AuthFrame';

/**
 * First run of an installation: its admin names the organization and the
 * first team, and works in that team from then on. There is no team yet, so
 * no app around it: the same frame as signing in.
 */
export function Setup({ onDone }: { onDone: () => Promise<void> }) {
  const navigate = useNavigate();
  const [organization, setOrganization] = useState('');
  const [team, setTeam] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await gettingStarted.setup(organization.trim(), team.trim());
      await onDone();
      navigate('/');
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : t('app.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthFrame>
      <form className="auth-card setup-card" onSubmit={(e) => void submit(e)}>
        <h1 className="auth-title">{t('setup.title')}</h1>
        <p className="auth-lead">{t('setup.intro')}</p>
        <label className="field">
          <span>{t('setup.organization')}</span>
          <input value={organization} onChange={(e) => setOrganization(e.target.value)} placeholder={t('setup.organizationHint')} maxLength={80} autoFocus required />
        </label>
        <label className="field">
          <span>{t('setup.team')}</span>
          <input value={team} onChange={(e) => setTeam(e.target.value)} placeholder={t('setup.teamHint')} maxLength={80} required />
        </label>
        <p className="muted small">{t('setup.later')}</p>
        <ErrorText>{error}</ErrorText>
        <button type="submit" className="btn btn-primary" disabled={busy || !organization.trim() || !team.trim()}>
          {busy ? t('app.loading') : t('setup.create')}
        </button>
      </form>
    </AuthFrame>
  );
}
