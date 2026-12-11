import { useId, useMemo, useState } from 'react';
import { TriangleAlert, X } from 'lucide-react';
import { chat, type ExpectedFigure, type FigureCandidate } from '../../api';
import { currentLanguage, t } from '../../i18n';
import { ErrorText, Icon, LoadFailed, Notice, useAction, useLoad } from '../../ui';

/** Figures a verified answer names at most, and the widest tolerance (as the server takes them). */
const MAX_EXPECTED = 12;
const MAX_TOLERANCE = 50;
/** The tolerance a figure starts with, in percent. */
const DEFAULT_TOLERANCE = 1;

const number = (n: number) => new Intl.NumberFormat(currentLanguage(), { maximumFractionDigits: 4 }).format(n);
const same = (a: { label: string; value: number }, b: { label: string; value: number }) => a.label === b.label && a.value === b.value;

/**
 * A lead verifies a reference question's answer: chooses, among the numbers of the evidence it cites, the figures
 * its answer must give again, each with how far from it still counts. The team's evaluations then compare every new
 * answer with them, by arithmetic: after another model, a guide edited or a dataset changed, the team sees which of
 * its approved answers still hold. The question must name a fixed period, or its figures move with the days.
 */
export function VerifyAnswer({ conversation, onSaved }: { conversation: string; onSaved: () => Promise<void> }) {
  const uid = useId();
  const { data, error, reload } = useLoad(() => chat.figures(conversation), [conversation]);
  const [figures, setFigures] = useState<ExpectedFigure[] | null>(null);
  const [fixed, setFixed] = useState<boolean | null>(null);
  const [search, setSearch] = useState('');
  const action = useAction();
  const chosen = figures ?? data?.expected ?? [];
  const period = fixed ?? Boolean(data && (data.names_period || data.expected.length > 0));
  const shown = useMemo(() => {
    const words = search.trim().toLowerCase();
    return (data?.candidates ?? []).filter((c) => !words || c.label.toLowerCase().includes(words) || c.evidence.toLowerCase() === words);
  }, [data, search]);
  if (!data) return error ? <LoadFailed error={error} retry={reload} compact /> : <p className="muted">{t('app.loading')}</p>;

  const toggle = (c: FigureCandidate, on: boolean) =>
    setFigures(on ? [...chosen, { label: c.label, value: c.value, tolerance: DEFAULT_TOLERANCE }] : chosen.filter((f) => !same(f, c)));
  const change = (i: number, patch: Partial<ExpectedFigure>) => setFigures(chosen.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const save = (list: ExpectedFigure[]) =>
    void action.run(async () => {
      const saved = await chat.setExpected(conversation, list, period);
      setFigures(saved.expected);
      await onSaved();
    });
  const full = chosen.length >= MAX_EXPECTED;
  const valid = chosen.every((f) => f.label.trim() && f.tolerance >= 0 && f.tolerance <= MAX_TOLERANCE);

  return (
    <div className="stack verify">
      <p className="muted small">{t('verify.intro')}</p>
      <p className="small verify-question">“{data.question}”</p>
      {!data.names_period && (
        <Notice tone="warn">
          <p>
            <Icon icon={TriangleAlert} /> {t('verify.noPeriod')}
          </p>
        </Notice>
      )}
      <section className="stack-tight" aria-labelledby={`${uid}-chosen`}>
        <h3 id={`${uid}-chosen`} className="small">
          {t('verify.chosen', { n: chosen.length, max: MAX_EXPECTED })}
        </h3>
        {chosen.length === 0 ? (
          <p className="muted small">{t('verify.none')}</p>
        ) : (
          <ul className="verify-chosen">
            {chosen.map((f, i) => (
              // By place, not by name: renaming a figure keeps its box (and the cursor in it).
              <li key={i} className="row">
                <input aria-label={t('verify.name', { n: i + 1 })} value={f.label} maxLength={80} onChange={(e) => change(i, { label: e.target.value })} />
                <span className="verify-value">{number(f.value)}</span>
                <label className="verify-tolerance">
                  <span>±</span>
                  <input
                    type="number"
                    min={0}
                    max={MAX_TOLERANCE}
                    step={0.5}
                    aria-label={t('verify.tolerance', { name: f.label })}
                    value={f.tolerance}
                    onChange={(e) => change(i, { tolerance: Number(e.target.value) })}
                  />
                  <span>%</span>
                </label>
                <button type="button" className="btn btn-icon btn-ghost" aria-label={t('verify.drop', { name: f.label })} onClick={() => setFigures(chosen.filter((_, j) => j !== i))}>
                  <Icon icon={X} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="stack-tight" aria-labelledby={`${uid}-numbers`}>
        <h3 id={`${uid}-numbers`} className="small">
          {t('verify.numbers')}
        </h3>
        {data.candidates.length === 0 ? (
          <p className="muted small">{t('verify.noNumbers')}</p>
        ) : (
          <>
            <input type="search" aria-label={t('verify.search')} placeholder={t('verify.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
            <ul className="verify-candidates">
              {shown.map((c) => {
                const on = chosen.some((f) => same(f, c));
                return (
                  <li key={`${c.evidence}:${c.row}:${c.column}`}>
                    <label className="check">
                      <input type="checkbox" checked={on} disabled={!on && full} onChange={(e) => toggle(c, e.target.checked)} />
                      <span>
                        <span className="muted">{c.evidence}</span> {c.label} <strong>{number(c.value)}</strong>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
      <label className="check">
        <input type="checkbox" checked={period} onChange={(e) => setFixed(e.target.checked)} />
        <span>{t('verify.fixed')}</span>
      </label>
      <ErrorText>{action.error}</ErrorText>
      <div className="row">
        <button type="button" className="btn btn-primary btn-small" disabled={action.busy || !chosen.length || !period || !valid} onClick={() => save(chosen)}>
          {t('verify.save')}
        </button>
        {data.expected.length > 0 && (
          <button type="button" className="btn btn-ghost btn-small" disabled={action.busy} onClick={() => save([])}>
            {t('verify.clear')}
          </button>
        )}
      </div>
    </div>
  );
}
