import { useEffect, useState, useId } from 'react';
import { admin, type TeamEvalRun } from '../api';
import { formatDate, formatUsd, ErrorText, Icon, LoadFailed, SettingRow, SettingsSection, useAction, useLoad, WarnTag } from '../ui';
import { currentLanguage, plural, t } from '../i18n';
import { TriangleAlert } from 'lucide-react';
import { Link } from '../router';
import { pageChatHref } from './chat/links';

const CHECKS = ['answered', 'cited', 'no_error', 'within_budget'] as const;

const number = (n: number) => new Intl.NumberFormat(currentLanguage(), { maximumFractionDigits: 4 }).format(n);

/**
 * A team's reference questions asked again with a model the organization
 * has, to see how it does on the team's own questions before giving it a
 * task: each answer checked without a second model, and how many of the
 * reference figures it found again.
 */
export function TeamEvals({ team }: { team: string }) {
  const uid = useId();
  const { data, error, reload } = useLoad(() => admin.teamEvals(team), [team]);
  const action = useAction();
  const [model, setModel] = useState('');
  const [repeats, setRepeats] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const running = data?.runs.some((r) => !r.finished_at) ?? false;

  // A run goes on in the background: read again while one runs.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void reload(), 5_000);
    return () => clearInterval(timer);
  }, [running, reload]);

  if (!data) {
    return (
      <SettingsSection title={t('eval.title')} description={t('eval.desc')}>
        <div className="set-row">{error ? <LoadFailed error={error} retry={reload} compact /> : <p className="muted">{t('app.loading')}</p>}</div>
      </SettingsSection>
    );
  }
  const chosen = model || data.analysis_model || data.models[0]?.id || '';
  const maxUsd = data.cases * repeats * data.max_usd_per_question;

  const start = () => {
    void action.confirmRun(t('eval.confirm', { n: data.cases * repeats, max: formatUsd(maxUsd) }), { confirm: t('eval.start') }, async () => {
      await admin.startEval(team, { model_id: chosen, repeats });
      await reload();
    });
  };

  return (
    <>
      <SettingsSection title={t('eval.title')} description={t('eval.desc')}>
        {data.cases === 0 ? (
          <p className="set-row muted">{t('eval.noCases')}</p>
        ) : (
          <>
            <p className="set-row muted small">
              {t('eval.verifiedOf', { verified: data.verified ?? 0, n: data.cases })} {t('eval.verifyHow')}
            </p>
            <SettingRow
              id={`${uid}-eval-model`}
              label={t('eval.model')}
              control={
                <select id={`${uid}-eval-model`} value={chosen} onChange={(e) => setModel(e.target.value)}>
                  {data.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} · {m.provider}
                    </option>
                  ))}
                </select>
              }
            />
            <SettingRow
              id={`${uid}-eval-repeats`}
              label={t('eval.repeats')}
              description={t('eval.repeatsDesc')}
              control={
                <select id={`${uid}-eval-repeats`} value={repeats} onChange={(e) => setRepeats(Number(e.target.value))}>
                  {Array.from({ length: data.max_repeats }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              }
            />
            <div className="set-foot">
              <div className="set-foot-start">
                <span className="muted small">{t('eval.cost', { n: data.cases * repeats, max: formatUsd(maxUsd) })}</span>
                <ErrorText>{action.error}</ErrorText>
              </div>
              <button type="button" className="btn btn-primary" disabled={action.busy || running || !chosen} onClick={() => void start()}>
                {t('eval.start')}
              </button>
            </div>
          </>
        )}
      </SettingsSection>

      {data.runs.length > 0 && (
        <SettingsSection wide title={t('eval.runs')}>
          <div className="table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('eval.model')}</th>
                  <th>{t('eval.when')}</th>
                  <th>{t('eval.passed')}</th>
                  <th>{t('eval.spent')}</th>
                  <th>
                    <span className="sr-only">{t('eval.details')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.runs.map((r) => (
                  <RunRows key={r.id} run={r} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />
                ))}
              </tbody>
            </table>
          </div>
        </SettingsSection>
      )}
    </>
  );
}

function RunRows({ run, open, onToggle }: { run: TeamEvalRun; open: boolean; onToggle: () => void }) {
  const total = run.cases * run.repeats;
  const figures = run.results.filter((x) => x.figures !== null);
  const found = figures.length ? figures.reduce((n, x) => n + x.figures!, 0) / figures.length : null;
  return (
    <>
      <tr>
        <td>{run.label}</td>
        <td>{formatDate(run.started_at)}</td>
        <td>
          {run.reason === 'guide' && <span className="tag">{t('eval.afterGuide')}</span>}{' '}
          {run.verified ? (
            // Verified answers first: the figures the team approved, given again or not.
            <span className={run.unchanged === run.verified ? '' : 'warn-text'}>
              {run.unchanged !== run.verified && <Icon icon={TriangleAlert} />}
              {t('eval.unchanged', { n: run.unchanged ?? 0, total: run.verified })}
              {' · '}
            </span>
          ) : null}
          {run.finished_at ? t('eval.passedOf', { passed: run.passed, total }) : t('eval.running', { done: run.results.length, total })}
          {run.stopped && <span className="muted"> · {t('eval.stopped', { done: run.results.length })}</span>}
          {found !== null && <span className="muted"> · {t('eval.figures', { pct: `${Math.round(found * 100)} %` })}</span>}
        </td>
        <td>{formatUsd(run.usd)}</td>
        <td>
          <button type="button" className="btn btn-small btn-ghost" aria-expanded={open} onClick={onToggle}>
            {t('eval.details')}
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5}>
            <ul className="eval-results">
              {run.results.map((x) => (
                <li key={`${x.question}:${x.attempt}`} className={x.passed ? 'is-pass' : 'is-fail'}>
                  <strong>{x.passed ? '✓' : '✗'}</strong> {x.question}
                  {run.repeats > 1 && <span className="muted"> ({x.attempt})</span>}
                  <span className="muted small">
                    {' '}
                    · {CHECKS.filter((c) => !x.checks[c]).map((c) => t(`eval.check.${c}`)).join(', ') || t('eval.allChecks')} ·{' '}
                    {plural(x.steps, 'eval.steps.one', 'eval.steps.other')} · {Math.round(x.seconds)} s · {formatUsd(x.usd)}
                    {x.figures !== null && ` · ${t('eval.figures', { pct: `${Math.round(x.figures * 100)} %` })}`}
                  </span>
                  {x.verdict && (
                    <>
                      {' '}
                      {x.verdict === 'same' ? <span className="tag good">{t('eval.verdict.same')}</span> : <WarnTag>{t(`eval.verdict.${x.verdict}`)}</WarnTag>}
                    </>
                  )}
                  {x.conversation_id && (
                    <>
                      {' '}
                      <Link href={pageChatHref('analysis', x.conversation_id)}>{t('eval.open')}</Link>
                    </>
                  )}
                  {x.case_id && x.verdict && (
                    <>
                      {' · '}
                      <Link href={pageChatHref('analysis', x.case_id)}>{t('eval.reference')}</Link>
                    </>
                  )}
                  {x.compared && x.compared.length > 0 && (
                    <ul className="eval-figures small">
                      {x.compared.map((f) => (
                        <li key={f.label} className={f.found === null ? 'warn-text' : undefined}>
                          {f.label}: {t('eval.expected', { value: number(f.expected), tolerance: number(f.tolerance) })} →{' '}
                          {f.found === null ? t('eval.notFound') : number(f.found)}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </td>
        </tr>
      )}
    </>
  );
}
