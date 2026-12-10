import { lazy, Suspense, useEffect, useState } from 'react';
import { files as filesApi, gettingStarted, type GettingStartedStatus } from '../api';
import { t, type MessageKey } from '../i18n';
import { Link, useNavigate } from '../router';
import { useTabReturns } from '../tabs';
import { Info, X } from 'lucide-react';
import { ErrorText, Icon, PageLoading, useAction } from '../ui';
import { NewConnection } from './NewConnection';
import { FilesPanel } from './FilesPanel';

/** The assistant's settings, for the organization's admin only: loaded when that step opens, not with the library. */
const AssistantSettings = lazy(() => import('./AdminAssistant').then((m) => ({ default: m.AssistantSettings })));
const Assistant = ({ org }: { org: string }) => (
  <Suspense fallback={<PageLoading />}>
    <AssistantSettings org={org} />
  </Suspense>
);

/** Whether this browser was told to hide the steps of this team. */
function wasHidden(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

/**
 * What is left before the team can make its first dashboard: its data, the
 * assistant's key and the dashboard itself. Each step is done right here, by
 * whoever may do it; the list goes away once all three are done. Once the team
 * has dashboards, what is left is one line; either can be hidden.
 */
export function GettingStarted({ onShown }: { onShown?: (shown: boolean) => void } = {}) {
  const navigate = useNavigate();
  const [status, setStatus] = useState<GettingStartedStatus | null>(null);
  const [open, setOpen] = useState<'connection' | 'files' | 'ai' | null>(null);
  const sample = useAction();

  const load = () => gettingStarted.status().then(setStatus, () => setStatus(null));
  // Read again when the home tab comes back in front: what was done in another tab (a connection, the
  // sample data, a first dashboard) shows here too.
  const returns = useTabReturns();
  useEffect(() => {
    void load();
  }, [returns]);

  // Hidden by the person: a team can work without the assistant (pages uploaded, Claude Code), and the steps
  // would otherwise stay on its home for good.
  // Read as it draws, so steps hidden before never show for a moment.
  const hiddenKey = status ? `start-hidden:${status.team}` : '';
  const [hiddenNow, setHidden] = useState(false);
  const hidden = hiddenNow || (hiddenKey !== '' && wasHidden(hiddenKey));
  const hide = () => {
    setHidden(true);
    try {
      localStorage.setItem(hiddenKey, '1');
    } catch {
      // Hidden for this visit only.
    }
  };

  const pending = Boolean(status) && !(status!.connection && status!.ai && status!.dashboard) && !(!status!.can_connect && !status!.can_set_ai && status!.connection && status!.ai);
  const shown = pending && !hidden;
  // A team that has dashboards already is past its first one: what is left is a line, not the page's lead.
  const compact = Boolean(status?.dashboard);
  // The page around says less while these steps lead the way.
  useEffect(() => {
    onShown?.(shown && !compact);
  }, [shown, compact, onShown]);

  if (!status || !shown) return null;

  const ready = status.connection && status.ai;
  const steps = [
    { key: 'connection' as const, done: status.connection, can: status.can_connect || status.can_import },
    { key: 'ai' as const, done: status.ai, can: status.can_set_ai },
  ];
  const hideButton = (
    <button type="button" className="btn btn-icon btn-ghost btn-small" aria-label={t('start.hide')} title={t('start.hide')} onClick={hide}>
      <Icon icon={X} />
    </button>
  );

  if (compact) {
    const left = steps.filter((s) => !s.done);
    return (
      <section className="start-strip" aria-label={t('start.title')}>
        <Icon icon={Info} />
        <div className="start-strip-text">
          {left.map((s) => (
            <p key={s.key} className="small">
              {s.can ? t(`start.strip.${s.key}` as MessageKey) : t(`start.${s.key}.ask` as MessageKey)}
            </p>
          ))}
          {open === 'ai' && (
            <div className="stack">
              <Assistant org={status.organization} />
              <div className="row">
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    setOpen(null);
                    void load();
                  }}
                >
                  {t('start.ai.close')}
                </button>
              </div>
            </div>
          )}
          {open === 'connection' && (
            <NewConnection
              team={status.team}
              onDone={async () => {
                setOpen(null);
                await load();
              }}
              onCancel={() => setOpen(null)}
            />
          )}
        </div>
        {open === null && (
          <span className="row">
            {left
              .filter((s) => s.can && (s.key !== 'connection' || status.can_connect))
              .map((s) => (
                <button key={s.key} type="button" className="btn btn-small" onClick={() => setOpen(s.key)}>
                  {t(`start.${s.key}.go` as MessageKey)}
                </button>
              ))}
            {hideButton}
          </span>
        )}
      </section>
    );
  }

  return (
    <section className="panel getting-started" aria-label={t('start.title')}>
      <div className="row spread start-head">
        <div className="stack-tight">
          <h2>{t('start.title')}</h2>
          <p className="muted small">{t('start.intro')}</p>
        </div>
        {hideButton}
      </div>
      <ol className="start-steps">
        {steps.map((s) => (
          <li key={s.key} className={s.done ? 'done' : ''}>
            <div className="row spread">
              <span className="stack-tight">
                <strong>{t(`start.${s.key}.title` as MessageKey)}</strong>
                <span className="muted small">
                  {s.done
                    ? t(`start.${s.key}.done` as MessageKey)
                    : s.key === 'connection' && !status.can_connect && status.can_import
                      ? t('start.connection.fileHint')
                      : s.can
                        ? t(`start.${s.key}.hint` as MessageKey)
                        : t(`start.${s.key}.ask` as MessageKey)}
                </span>
                {s.key === 'connection' && !s.done && status.can_connect && status.can_import && <span className="muted small">{t('start.connection.file')}</span>}
              </span>
              {!s.done && s.can && open === null && (
                <span className="row">
                  {(s.key !== 'connection' || status.can_connect) && (
                    <button type="button" className="btn btn-small" onClick={() => setOpen(s.key)}>
                      {t(`start.${s.key}.go` as MessageKey)}
                    </button>
                  )}
                  {s.key === 'connection' && status.can_import && (
                    <button type="button" className="btn btn-small" onClick={() => setOpen('files')}>
                      {t('start.connection.fileGo')}
                    </button>
                  )}
                  {s.key === 'connection' && status.can_import && (
                    // The quickest way to see the platform: made-up data with its datasets and a dashboard, opened right away.
                    <button
                      type="button"
                      className="btn btn-small"
                      disabled={sample.busy}
                      onClick={() =>
                        void sample.run(async () => {
                          const r = await filesApi.sample();
                          await load();
                          navigate(`/d/${encodeURIComponent(r.dashboard)}`);
                        })
                      }
                    >
                      {sample.busy ? t('files.importing') : t('start.connection.sampleGo')}
                    </button>
                  )}
                </span>
              )}
              {s.done && <span className="tag good">{t('start.doneTag')}</span>}
            </div>
            {s.key === 'connection' && <ErrorText>{sample.error}</ErrorText>}
            {open === 'connection' && s.key === 'connection' && (
              <NewConnection
                team={status.team}
                onDone={async () => {
                  setOpen(null);
                  await load();
                }}
                onCancel={() => setOpen(null)}
              />
            )}
            {open === 'files' && s.key === 'connection' && (
              <div className="stack files-choice">
                <FilesPanel
                  compact
                  sample
                  onImported={() => load()}
                  onSample={async (r) => {
                    // The steps say the data is there before the sample dashboard opens.
                    await load();
                    navigate(`/d/${encodeURIComponent(r.dashboard)}`);
                  }}
                />
                <div className="row">
                  <button type="button" className="btn btn-small" onClick={() => setOpen(null)}>
                    {t('start.ai.close')}
                  </button>
                </div>
              </div>
            )}
            {open === 'ai' && s.key === 'ai' && (
              <div className="stack">
                <Assistant org={status.organization} />
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => {
                      setOpen(null);
                      void load();
                    }}
                  >
                    {t('start.ai.close')}
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
        <li className={status.dashboard ? 'done' : ''}>
          <div className="row spread">
            <span className="stack-tight">
              <strong>{t('start.dashboard.title')}</strong>
              <span className="muted small">{ready ? t('start.dashboard.hint') : t('start.dashboard.wait')}</span>
            </span>
            {ready ? (
              <Link href="/new" className="btn btn-small btn-primary">
                {t('start.dashboard.go')}
              </Link>
            ) : (
              <button type="button" className="btn btn-small" disabled>
                {t('start.dashboard.go')}
              </button>
            )}
          </div>
        </li>
      </ol>
    </section>
  );
}
