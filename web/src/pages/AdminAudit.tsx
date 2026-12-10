import { useCallback, useEffect, useState } from 'react';
import type { AuditEntry, AuditPage } from '../api';
import { currentLanguage, hasMessage, relativeTime, t } from '../i18n';
import { ErrorText, SettingsSection } from '../ui';

/**
 * The audit log: who shared or published what, who changed people,
 * permissions, connections, guides or certifications, and what was asked of
 * the AI. Newest first, a page at a time.
 */
export function AuditLog(props: { load: (before?: number) => Promise<AuditPage>; showTeam: boolean }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const { load } = props;
  const fetchPage = useCallback(async (before?: number) => {
    setBusy(true);
    setError('');
    try {
      const page = await load(before);
      setEntries((cur) => (before && cur ? [...cur, ...page.entries] : page.entries));
      setMore(page.more);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('app.error'));
    } finally {
      setBusy(false);
    }
  }, [load]);

  useEffect(() => {
    void fetchPage();
  }, [fetchPage]);

  return (
    <SettingsSection title={t('sec.audit.recent')} description={t('sec.audit.desc')} info={t('audit.intro')}>
      {(error || !entries || entries.length === 0) && (
        <div className="set-row">
          <ErrorText>{error}</ErrorText>
          {!entries && !error && <p className="muted">{t('app.loading')}</p>}
          {entries?.length === 0 && <p className="muted">{t('audit.empty')}</p>}
        </div>
      )}
      {entries && entries.length > 0 && (
        <ol className="audit-list">
          {entries.map((e) => (
            <li key={e.id}>
              <div className="audit-head">
                <strong>{actionLabel(e.action)}</strong>
                {e.target && !e.action.startsWith('ai.') && <code>{e.target}</code>}
                {props.showTeam && e.team && <span className="tag">{e.team.name}</span>}
              </div>
              <p className="muted small">
                <span title={e.actor?.email}>{e.actor?.name ?? (e.action.startsWith('scim.') ? t('audit.directory') : t('audit.someone'))}</span> ·{' '}
                <time dateTime={e.at} title={new Date(e.at).toLocaleString(currentLanguage())}>
                  {relativeTime(e.at)}
                </time>
              </p>
              <Details entry={e} />
            </li>
          ))}
        </ol>
      )}
      {more && entries && (
        <div className="set-foot">
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => void fetchPage(entries.at(-1)?.id)}>
            {busy ? t('app.loading') : t('audit.more')}
          </button>
        </div>
      )}
    </SettingsSection>
  );
}

function actionLabel(action: string): string {
  const key = `audit.action.${action}`;
  return hasMessage(key) ? t(key) : action;
}

function Details({ entry: e }: { entry: AuditEntry }) {
  const d = e.details;
  if (e.action === 'ai.question' || e.action === 'ai.analysis') {
    const tools = Object.entries((d['tools'] as Record<string, number> | undefined) ?? {});
    return (
      <div className="audit-details small">
        {typeof d['question'] === 'string' && <p className="audit-question">«{d['question']}»</p>}
        <p className="muted">
          {tools.length ? t('audit.tools', { list: tools.map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(', ') }) : t('audit.noTools')}
          {typeof d['usd'] === 'number' ? ` · ${new Intl.NumberFormat(currentLanguage(), { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(d['usd'])}` : ''}
        </p>
      </div>
    );
  }
  const parts = Object.entries(d)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
  if (!parts.length) return null;
  return <p className="audit-details muted small">{parts.join(' · ')}</p>;
}
