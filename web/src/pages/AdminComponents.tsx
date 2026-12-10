import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Trash2, X } from 'lucide-react';
import { admin, type OwnComponentVersion, type TeamAdmin } from '../api';
import { answerScriptRequest } from '../frameScripts';
import { currentLanguage, relativeTime, t, type MessageKey } from '../i18n';
import { confirmAction, ErrorText, Icon, useAction, useLoad, WarnTag, PageLoading, ListTable, SettingsSection, LoadFailed, StaleNotice } from '../ui';
import { frameAddress } from './dashboard/frame';
import { useLocation, useNavigate } from '../router';

/**
 * The team's own components: the assistant writes one when no plugin's fits,
 * and a lead reviews each version here (what it shows, its attributes, its
 * code, drawn with its sample data) before a dashboard using it can be
 * published. The code runs inside the dashboard's isolated frame, like a
 * plugin's: it gets its attributes and data and reaches nothing else.
 */
export function OwnComponents({ team, data, reload }: { team: string; data: TeamAdmin; reload: () => Promise<void> | void }) {
  // The component under review is in the address (?component=), so Back, a reload or a link opens it again.
  const { query } = useLocation();
  const go = useNavigate();
  const open = query.get('component');
  const setOpen = (tag: string | null) => go(`/admin/t/${team}?tab=components${tag ? `&component=${encodeURIComponent(tag)}` : ''}`);
  const locale = data.region.locale ?? data.region_defaults.locale;
  if (open) return <OwnComponentReview team={team} tag={open} locale={locale} onBack={() => setOpen(null)} reload={reload} />;
  return (
    <SettingsSection wide title={t('sec.own.title')} description={t('sec.own.desc')} info={t('own.intro')}>
      {data.own_components.length === 0 && (
        <div className="set-row">
          <p className="muted">{t('own.noneTitle')}</p>
        </div>
      )}
      {data.own_components.length > 0 && (
        <ListTable
          label={t('sec.own.title')}
          rows={data.own_components}
          rowKey={(c) => c.tag}
          columns={[
            {
              key: 'component',
              kind: 'name',
              width: 'minmax(200px, 1.2fr)',
              title: t('own.col.component'),
              cell: (c) => (
                <>
                  <span className="lt-title">{c.title}</span>
                  <code className="lt-sub">{`<${c.tag}>`}</code>
                </>
              ),
            },
            {
              key: 'versions',
              kind: 'text',
              width: 'minmax(min-content, 2fr)',
              title: t('own.col.versions'),
              cell: (c) =>
                c.pending || c.approved || c.rejected ? (
                  <span className="lt-tags">
                    {c.pending && <WarnTag>{t('own.waiting', { n: c.pending.version })}</WarnTag>}
                    {c.approved && <span className="tag good">{t('own.approved', { n: c.approved.version })}</span>}
                    {c.rejected && <span className="tag">{t('own.rejected', { n: c.rejected.version })}</span>}
                  </span>
                ) : null,
            },
            {
              key: 'actions',
              kind: 'controls',
              width: 'max-content',
              title: t('common.actions'),
              quietTitle: true,
              cell: (c) => (
                <button type="button" className={`btn btn-small${c.pending ? ' btn-primary' : ''}`} onClick={() => setOpen(c.tag)}>
                  {c.pending ? t('own.review') : t('own.open')}
                </button>
              ),
            },
          ]}
        />
      )}
    </SettingsSection>
  );
}

function OwnComponentReview(props: { team: string; tag: string; locale: string; onBack: () => void; reload: () => Promise<void> | void }) {
  const { data, error, reload } = useLoad(() => admin.ownComponent(props.team, props.tag), [props.team, props.tag]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const action = useAction();
  if (!data) return error ? <LoadFailed error={error} retry={reload} /> : <PageLoading />;
  const version = data.versions.find((v) => v.version === chosen) ?? data.versions[0]!;

  const decide = (decision: 'approve' | 'reject') =>
    void action.run(async () => {
      await admin.reviewComponent(props.team, props.tag, version.version, decision, note);
      setNote('');
      await reload();
      await props.reload();
    });
  const remove = async () => {
    if (!(await confirmAction(t('own.confirmDelete', { tag: props.tag }), { danger: true, confirm: t('own.delete') }))) return;
    void action.run(async () => {
      await admin.deleteComponent(props.team, props.tag);
      await props.reload();
      props.onBack();
    });
  };

  return (
    <div className="panel own-review">
      {error && <StaleNotice error={error} retry={reload} />}
      <button type="button" className="btn btn-small btn-ghost own-back" onClick={props.onBack}>
        <Icon icon={ArrowLeft} />
        {t('own.back')}
      </button>
      <div className="stack-tight">
        <h2>{version.spec.title}</h2>
        <code className="muted small">{`<${data.tag}>`}</code>
        <p className="muted">{version.spec.description}</p>
      </div>
      <label className="field inline">
        <span>{t('own.version')}</span>
        <select value={version.version} onChange={(e) => setChosen(Number(e.target.value))}>
          {data.versions.map((v) => (
            <option key={v.version} value={v.version}>
              {t('own.versionOption', { n: v.version, status: t(`own.status.${v.status}` as MessageKey) })}
            </option>
          ))}
        </select>
      </label>
      <p className="small muted">
        {t('own.proposed', { who: version.proposed_by ?? '—', when: relativeTime(version.proposed_at) })}
        {version.reviewed_at && ` · ${t('own.reviewedBy', { who: version.reviewed_by ?? '—', when: relativeTime(version.reviewed_at) })}`}
        {version.review_note && ` · «${version.review_note}»`}
      </p>

      <h3>{t('own.preview')}</h3>
      {/* Each version has its own script: a frame of its own, whose policy names that script's hash. */}
      {version.frame ? <Preview key={version.frame.sha256} version={version} locale={props.locale} /> : <p className="muted small">{t('own.noPreview')}</p>}

      <h3>{t('own.attributes')}</h3>
      <div className="table-wrap">
        <table className="admin-table own-attributes">
          <thead>
            <tr>
              <th>{t('own.attr.name')}</th>
              <th>{t('own.attr.type')}</th>
              <th>{t('own.attr.description')}</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(version.spec.attributes).map(([name, a]) => (
              <tr key={name}>
                <td>
                  <code>{name}</code>
                  {a.required && <span className="muted small"> {t('own.attr.required')}</span>}
                </td>
                <td className="small">{a.values ? `${a.type}: ${a.values.join(', ')}` : a.of ? `${a.type} (${a.of})` : a.type}</td>
                <td className="small">{a.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small">
        {t('own.example')} <code>{version.spec.example}</code>
      </p>

      <h3>{t('own.code')}</h3>
      <p className="muted small">{t('own.codeHint')}</p>
      <pre className="own-code">
        <code>{version.code}</code>
      </pre>

      {version.status === 'pending' && (
        <div className="own-decide stack">
          <label className="field">
            <span>{t('own.note')}</span>
            <textarea value={note} maxLength={1000} rows={2} onChange={(e) => setNote(e.target.value)} placeholder={t('own.notePlaceholder')} />
          </label>
          <div className="row">
            <button type="button" className="btn btn-primary btn-small" disabled={action.busy} onClick={() => decide('approve')}>
              <Icon icon={Check} />
              {t('own.approve')}
            </button>
            <button type="button" className="btn btn-small btn-danger" disabled={action.busy} onClick={() => decide('reject')}>
              <Icon icon={X} />
              {t('own.reject')}
            </button>
          </div>
        </div>
      )}
      <ErrorText>{action.error}</ErrorText>
      <div className="row own-delete">
        <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} onClick={() => void remove()}>
          <Icon icon={Trash2} />
          {t('own.delete')}
        </button>
      </div>
    </div>
  );
}

/** The component's example drawn with its sample data, in the same isolated frame as a dashboard. */
function Preview({ version, locale }: { version: OwnComponentVersion; locale: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(240);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!ref.current || event.source !== ref.current.contentWindow) return;
      const msg = event.data as { type?: string; height?: unknown } | null;
      if (answerScriptRequest(msg, ref.current.contentWindow!)) return;
      if (msg?.type === 'ready') setReady(true);
      if (msg?.type === 'height' && typeof msg.height === 'number') setHeight(Math.min(Math.max(msg.height, 80), 1200));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!ready) return;
    ref.current?.contentWindow?.postMessage(
      {
        type: 'render',
        html: `<section data-block="Preview">${version.spec.example}</section>`,
        data: Object.fromEntries(Object.entries(version.spec.sample).map(([k, v]) => [k, { ...v, truncated: false }])),
        filters: {},
        theme: document.documentElement.dataset['theme'] === 'dark' ? 'dark' : 'light',
        locale,
        language: currentLanguage(),
        // The preview shows at most 1,200 px: past that the example scrolls inside.
        maxHeight: 1200,
      },
      '*',
    );
  }, [ready, version, locale]);

  return (
    <iframe
      ref={ref}
      className="own-preview"
      title={t('own.preview')}
      sandbox="allow-scripts"
      src={frameAddress(['core'], version.frame)}
      style={{ height }}
    />
  );
}
