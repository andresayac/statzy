import { useEffect, useId, useRef, useState } from 'react';
import { FileInput, TriangleAlert } from 'lucide-react';
import { bundles, errorText, type BundleImported, type BundlePlan, type BundleStatus } from '../api';
import { plural, t, translateError, type MessageKey } from '../i18n';
import { Dialog, ErrorText, Icon, Notice } from '../ui';
import { base64 } from './PageUpload';

/** A bundle's zip as the server takes it at most, unpacked: a page, its images and its text. */
export const BUNDLE_MAX_BYTES = 26 * 1024 * 1024;

const STATUS_TAG: Record<BundleStatus, string> = { new: 'tag accent', changed: 'tag', unchanged: 'tag' };

/**
 * Importing a dashboard exported as files (a zip): first what it would do (under which name, on which of the
 * team's connections its datasets run, what is new or changed), then doing it, and what happened to each part.
 * Nothing is published: the dashboard becomes a draft that someone reviews.
 */
export function BundleImport({ file, onClose, onOpen }: { file: File; onClose: () => void; onOpen: (name: string) => void }) {
  const uid = useId();
  const [zip, setZip] = useState<string | null>(null);
  const [plan, setPlan] = useState<BundlePlan | null>(null);
  const [name, setName] = useState('');
  const [connections, setConnections] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<BundleImported | null>(null);
  const asked = useRef(0);

  /** What importing would do with these choices; the newest answer wins. */
  const check = async (body: string, choices: { name?: string; connections?: Record<string, string> }) => {
    const n = ++asked.current;
    setError('');
    try {
      const p = await bundles.plan({ zip: body, ...choices });
      if (n !== asked.current) return;
      setPlan(p);
      setName((was) => was || p.name);
    } catch (err) {
      if (n === asked.current) setError(errorText(err));
    }
  };

  useEffect(() => {
    if (file.size > BUNDLE_MAX_BYTES) {
      setError(t('page.upload.tooLarge', { max: '26 MB' }));
      return;
    }
    void file.arrayBuffer().then((bytes) => {
      const body = base64(bytes);
      setZip(body);
      void check(body, {});
    });
    // The file is chosen once, when the dialog opens.
  }, [file]);

  const rename = () => {
    if (zip && plan && name.trim() && name.trim() !== plan.name) void check(zip, { name: name.trim(), connections });
  };
  const pick = (from: string, to: string) => {
    const next = { ...connections, [from]: to };
    setConnections(next);
    if (zip) void check(zip, { ...(plan ? { name: plan.name } : {}), connections: next });
  };

  const run = async () => {
    if (!zip || !plan) return;
    setBusy(true);
    setError('');
    try {
      setDone(await bundles.import({ zip, name: plan.name, connections }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  // Datasets to save need a connection here; the same ones again do not.
  const unmapped = plan ? plan.connections.filter((c) => !c.to && plan.datasets.some((d) => d.status !== 'unchanged' && d.connection === null)) : [];
  const ready = Boolean(plan && !plan.blocked && !unmapped.length && name.trim() === plan.name);

  return (
    <Dialog onClose={onClose} labelledBy={`${uid}-title`} className="bundle-dialog">
      <div className="modal-head">
        <div className="stack-tight">
          <h2 id={`${uid}-title`}>{done ? t(done.dashboard.status === 'failed' ? 'bundle.done.failedTitle' : 'bundle.done.title') : t('bundle.title')}</h2>
          {plan && (
            <span className="muted small">
              {t('bundle.from', { title: plan.title, version: t(`bundle.version.${plan.exported}` as MessageKey), platform: plan.platform })}
            </span>
          )}
        </div>
        <button type="button" className="btn" onClick={onClose}>
          {t('drill.close')}
        </button>
      </div>
      <div className="modal-body stack">
        {done ? (
          <Result done={done} onOpen={onOpen} />
        ) : !plan ? (
          error ? <ErrorText>{error}</ErrorText> : <p className="muted">{t('bundle.reading')}</p>
        ) : (
          <>
            {plan.newer && <Notice tone="warn" live={false}>{t('bundle.newer')}</Notice>}
            <label className="field">
              <span>{t('bundle.name')}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} onBlur={rename} onKeyDown={(e) => e.key === 'Enter' && rename()} spellCheck={false} />
            </label>
            {plan.blocked ? (
              <ErrorText>{t(plan.blocked === 'name_taken' ? 'bundle.nameTaken' : 'bundle.archivedName')}</ErrorText>
            ) : (
              <p>{t(`bundle.dashboard.${plan.dashboard}` as MessageKey)}</p>
            )}

            {plan.connections.length > 0 && (
              <section className="stack-tight">
                <h3>{t('bundle.connections')}</h3>
                <p className="muted small">{t('bundle.connections.hint')}</p>
                {plan.choices.length === 0 && <ErrorText small>{t('bundle.connection.none')}</ErrorText>}
                <ul className="token-list">
                  {plan.connections.map((c) => (
                    <li key={c.name}>
                      <span>
                        <strong>{c.name}</strong> <span className="muted">({c.kind})</span>
                      </span>
                      <span className="stack-tight bundle-pick">
                        <select aria-label={c.name} value={c.to ?? ''} onChange={(e) => pick(c.name, e.target.value)}>
                          {!c.to && <option value="">{t('bundle.connection.choose')}</option>}
                          {plan.choices.map((x) => (
                            <option key={x.name} value={x.name}>
                              {x.name} ({x.kind})
                            </option>
                          ))}
                        </select>
                        {c.guessed && <span className="muted small">{t('bundle.connection.guessed')}</span>}
                        {c.other_dialect && (
                          <span className="tag warn">
                            <Icon icon={TriangleAlert} />
                            {t('bundle.connection.dialect')}
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {plan.datasets.length > 0 && (
              <section className="stack-tight">
                <h3>{t('bundle.datasets')}</h3>
                <ul className="token-list">
                  {plan.datasets.map((d) => (
                    <li key={d.name}>
                      <code>{d.name}</code>
                      <span className="row">
                        {d.loses_certification && (
                          <span className="tag warn">
                            <Icon icon={TriangleAlert} />
                            {t('bundle.losesCertification')}
                          </span>
                        )}
                        <span className={STATUS_TAG[d.status]}>{t(`bundle.status.${d.status}` as MessageKey)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {plan.components.length > 0 && (
              <section className="stack-tight">
                <h3>{t('bundle.components')}</h3>
                <ul className="token-list">
                  {plan.components.map((c) => (
                    <li key={c.tag}>
                      <code>{`<${c.tag}>`}</code>
                      <span className={STATUS_TAG[c.status]}>{t(`bundle.status.${c.status}` as MessageKey)}</span>
                    </li>
                  ))}
                </ul>
                {plan.components.some((c) => c.status !== 'unchanged') && <p className="muted small">{t('bundle.componentsReview')}</p>}
              </section>
            )}

            {(plan.images > 0 || plan.page || plan.missing_tables.length > 0) && (
              <div className="stack-tight">
                {plan.images > 0 && <p className="muted small">{plural(plan.images, 'bundle.images.one', 'bundle.images.other')}</p>}
                {plan.page && <p className="muted small">{t('bundle.page')}</p>}
                {plan.missing_tables.length > 0 && (
                  <Notice tone="warn" live={false}>
                    {t('bundle.missingTables', { tables: plan.missing_tables.join(', ') })}
                  </Notice>
                )}
              </div>
            )}
            <p className="muted small">{t('bundle.noData')}</p>
          </>
        )}
      </div>
      {/* Below what scrolls: the way on is always in view, however long the lists. */}
      {plan && !done && (
        <div className="bundle-foot stack-tight">
          <ErrorText>{error}</ErrorText>
          <div className="row">
            <button type="button" className="btn btn-primary" disabled={!ready || busy} onClick={() => void run()}>
              <Icon icon={FileInput} />
              {busy ? t('bundle.importing') : t('bundle.import')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** What the import did: each dataset and component, then the dashboard, with a way to open its draft. */
function Result({ done, onOpen }: { done: BundleImported; onOpen: (name: string) => void }) {
  const said = (e: { message: string; code: string | null; params: Record<string, string | number> | null } | null) =>
    e ? translateError(e.message, e.code ?? undefined, e.params ?? undefined) : '';
  const failed = done.dashboard.status === 'failed';
  return (
    <>
      {done.datasets.length > 0 && (
        <section className="stack-tight">
          <h3>{t('bundle.datasets')}</h3>
          <ul className="token-list">
            {done.datasets.map((d) => (
              <li key={d.name}>
                <code>{d.name}</code>
                <span className={d.status === 'failed' ? 'tag warn' : d.status === 'unchanged' ? 'tag' : 'tag good'}>
                  {d.status === 'failed' && <Icon icon={TriangleAlert} />}
                  {t(`bundle.result.${d.status}` as MessageKey)}
                </span>
                {d.error && <ErrorText small>{said(d.error)}</ErrorText>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {done.components.length > 0 && (
        <section className="stack-tight">
          <h3>{t('bundle.components')}</h3>
          <ul className="token-list">
            {done.components.map((c) => (
              <li key={c.tag}>
                <code>{`<${c.tag}>`}</code>
                <span className={c.status === 'failed' ? 'tag warn' : 'tag'}>
                  {c.status === 'failed' && <Icon icon={TriangleAlert} />}
                  {t(`bundle.result.${c.status}` as MessageKey)}
                </span>
                {c.error && <ErrorText small>{said(c.error)}</ErrorText>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {done.images.failed > 0 && <Notice tone="warn" live={false}>{t('bundle.done.imagesFailed', { n: done.images.failed })}</Notice>}
      {done.page && !done.page.allowed && <p className="muted small">{t('bundle.done.pageWaits')}</p>}
      {failed ? (
        <>
          <ErrorText>{t('bundle.done.failed', { error: said(done.dashboard.error) })}</ErrorText>
          <p className="muted small">{t('bundle.done.retry')}</p>
        </>
      ) : (
        <>
          <Notice tone="good">{done.dashboard.status === 'unchanged' ? t('bundle.done.unchanged') : t('bundle.done.draft', { n: done.dashboard.version ?? 1 })}</Notice>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => onOpen(done.name)}>
              {t('bundle.open')}
            </button>
          </div>
        </>
      )}
    </>
  );
}
