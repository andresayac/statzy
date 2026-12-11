import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Download } from 'lucide-react';
import { downloadFile, errorText, type AuditEntry, type AuditFilters, type AuditPage } from '../api';
import { currentLanguage, hasMessage, relativeTime, t, type MessageKey } from '../i18n';
import { ErrorText, Icon, ListTable, SettingsSection } from '../ui';

/**
 * The audit log: who shared or published what, who changed people,
 * permissions, connections, guides or certifications, and what was asked of
 * the AI. Newest first, a page at a time; narrowed by kind of action, person
 * and days, and downloaded as CSV with the same filters.
 */

/** Kinds of action a reader picks from: each a list of families (prefixes) of the actions recorded. */
const KINDS: Record<string, string> = {
  people: 'member.,invitation.,area.,team.,org_admin.',
  security: 'auth.,two_factor.,password.,session.,sso.,scim.,token.,domain.',
  dashboards: 'dashboard.,share.,schedule.,channel.,component.,design.',
  data: 'connection.,dataset.,file.,agent.,extract.',
  assistant: 'ai.,analysis.,investigation.,guide.,app.',
  organization: 'org.,organization.,plugin.,audit.',
};

export function AuditLog(props: { load: (before?: number, filters?: AuditFilters) => Promise<AuditPage>; csv?: (filters: AuditFilters) => string; showTeam: boolean }) {
  const uid = useId();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** What the form holds, and what the list shows (applied). */
  const [kind, setKind] = useState('');
  const [person, setPerson] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [applied, setApplied] = useState<AuditFilters>({});
  const filtered = Object.keys(applied).length > 0;

  const { load } = props;
  const fetchPage = useCallback(async (before?: number) => {
    setBusy(true);
    setError('');
    try {
      const page = await load(before, applied);
      setEntries((cur) => (before && cur ? [...cur, ...page.entries] : page.entries));
      setMore(page.more);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, [load, applied]);

  useEffect(() => {
    void fetchPage();
  }, [fetchPage]);

  const apply = (e?: FormEvent) => {
    e?.preventDefault();
    setApplied({
      ...(kind ? { action: KINDS[kind] } : {}),
      ...(person.trim() ? { actor: person.trim() } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    });
  };
  const clear = () => {
    setKind('');
    setPerson('');
    setFrom('');
    setTo('');
    setApplied({});
  };
  const { csv } = props;

  return (
    <SettingsSection
      wide
      title={t('sec.audit.recent')}
      description={t('sec.audit.desc')}
      info={t('audit.intro')}
      action={
        csv && (
          <button type="button" className="btn btn-small" onClick={() => void downloadFile(csv(applied), 'activity.csv').catch((err: unknown) => setError(errorText(err)))}>
            <Icon icon={Download} />
            {t('audit.download')}
          </button>
        )
      }
    >
      <form className="set-row audit-filters" onSubmit={apply}>
        <div className="row">
          <label className="field inline">
            <span>{t('audit.filter.kind')}</span>
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">{t('audit.kind.all')}</option>
              {Object.keys(KINDS).map((k) => (
                <option key={k} value={k}>
                  {t(`audit.kind.${k}` as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <label className="field inline">
            <span>{t('audit.filter.person')}</span>
            <input type="email" value={person} placeholder="name@example.com" onChange={(e) => setPerson(e.target.value)} />
          </label>
          <label className="field inline" htmlFor={`${uid}-from`}>
            <span>{t('audit.filter.from')}</span>
            <input id={`${uid}-from`} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field inline" htmlFor={`${uid}-to`}>
            <span>{t('audit.filter.to')}</span>
            <input id={`${uid}-to`} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-small">
            {t('audit.filter.apply')}
          </button>
          {filtered && (
            <button type="button" className="btn btn-small btn-ghost" onClick={clear}>
              {t('audit.filter.clear')}
            </button>
          )}
        </div>
      </form>
      {(error || !entries || entries.length === 0) && (
        <div className="set-row">
          <ErrorText>{error}</ErrorText>
          {!entries && !error && <p className="muted">{t('app.loading')}</p>}
          {entries?.length === 0 && <p className="muted">{filtered ? t('audit.noneFiltered') : t('audit.empty')}</p>}
        </div>
      )}
      {entries && entries.length > 0 && (
        <ListTable
          label={t('sec.audit.recent')}
          rows={entries}
          rowKey={(e) => String(e.id)}
          columns={[
            {
              key: 'what',
              kind: 'name',
              width: 'minmax(220px, 1.3fr)',
              title: t('audit.col.what'),
              cell: (e) => (
                <span className="lt-title">
                  {actionLabel(e.action)}
                  {e.target && !e.action.startsWith('ai.') && <code className="audit-target">{e.target}</code>}
                  {props.showTeam && e.team && <span className="tag">{e.team.name}</span>}
                </span>
              ),
            },
            {
              key: 'who',
              kind: 'text',
              width: 'minmax(0, 0.7fr)',
              title: t('audit.col.who'),
              cell: (e) => <span title={e.actor?.email}>{e.actor?.name ?? whoElse(e)}</span>,
            },
            {
              key: 'when',
              kind: 'text',
              width: 'minmax(0, 0.6fr)',
              title: t('audit.col.when'),
              cell: (e) => (
                <time dateTime={e.at} title={new Date(e.at).toLocaleString(currentLanguage())}>
                  {relativeTime(e.at)}
                </time>
              ),
            },
            { key: 'details', kind: 'text', width: 'minmax(0, 2fr)', title: t('audit.col.details'), cell: (e) => <Details entry={e} /> },
          ]}
        />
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

/** Who did it when no person did: the organization's directory (SCIM), the server's command line, or someone since deleted. */
function whoElse(e: AuditEntry): string {
  if (e.details['via'] === 'cli') return t('audit.command_line');
  return e.action.startsWith('scim.') ? t('audit.directory') : t('audit.someone');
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
