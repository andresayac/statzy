import { memo, useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, CircleHelp, ThumbsDown, ThumbsUp, TriangleAlert, type LucideIcon } from 'lucide-react';
import { api, chat, errorText, type AnalysisAnswer as Answer, type ChatChange, type DashboardSummary, type Evidence, type RatingSummary } from '../api';
import { useNavigate } from '../router';
import { useTabActive } from '../tabs';
import { currentLanguage, relativeTime, t, type Language, type MessageKey } from '../i18n';
import { compare, parseCondition } from '../../../src/shared/template';
import { CopyButton, Dialog, ErrorText, Icon } from '../ui';
import { answerScriptRequest } from '../frameScripts';
import { appToolOf } from './chat/steps';
import { answerToMarkdown, downloadText, fileName, toCsv } from './chat/export';

/**
 * An analysis answer: the conclusion, findings with how sure they are and the
 * queries behind them, what was ruled out, what could not be checked and the
 * next step, with tables and charts drawn by the same components as dashboards.
 */

/** Evidence is fetched once per conversation and id. */
const cache = new Map<string, Promise<Evidence>>();
function loadEvidence(conversation: string, id: string): Promise<Evidence> {
  const key = `${conversation}/${id}`;
  let p = cache.get(key);
  if (!p) {
    p = chat.evidence(conversation, id);
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

function attr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** The rows and columns a visual shows: its conditions, order and limit applied to the evidence. */
export function shape(evidence: Evidence, visual: Answer['visuals'][number]): Pick<Evidence, 'columns' | 'rows' | 'truncated'> {
  const index = new Map(evidence.columns.map((c, i) => [c.name, i]));
  const at = (row: unknown[], col: string) => row[index.get(col) ?? -1];
  const conditions = (visual.where ?? []).map(parseCondition).filter((c): c is NonNullable<ReturnType<typeof parseCondition>> => c !== null);
  let rows = evidence.rows.filter((r) =>
    conditions.every((c) => compare(at(r, c.left[0] ?? ''), c.op, c.right.kind === 'path' ? at(r, c.right.value[0] ?? '') : c.right.value)),
  );
  if (visual.sort_by && index.has(visual.sort_by)) {
    const col = visual.sort_by;
    const sign = visual.order === 'asc' ? 1 : -1;
    rows = [...rows].sort((a, b) => {
      const x = at(a, col);
      const y = at(b, col);
      const nx = Number(x);
      const ny = Number(y);
      const d = Number.isFinite(nx) && Number.isFinite(ny) && x !== '' && y !== '' ? nx - ny : String(x ?? '').localeCompare(String(y ?? ''));
      return d * sign;
    });
  }
  if (visual.limit) rows = rows.slice(0, visual.limit);
  const keep = visual.kind === 'table' && visual.columns?.length ? visual.columns.filter((c) => index.has(c)) : null;
  if (!keep) return { columns: evidence.columns, rows, truncated: evidence.truncated };
  return {
    columns: keep.map((c) => evidence.columns[index.get(c)!]!),
    rows: rows.map((r) => keep.map((c) => at(r, c))),
    truncated: evidence.truncated,
  };
}

/** Without the team's locale, numbers are written as the interface language usually writes them. */
const USUAL_LOCALE: Record<Language, string> = { en: 'en-US', es: 'es-ES', pt: 'pt-BR', fr: 'fr-FR' };

function frameLocale(locale?: string): string {
  return locale ?? USUAL_LOCALE[currentLanguage()];
}

/** One table or chart of the answer, drawn in the same sandboxed frame as dashboards. */
function VisualFrame({
  conversation,
  visual,
  locale,
  wide = false,
}: {
  conversation: string;
  visual: Answer['visuals'][number];
  locale?: string | undefined;
  /** Drawn at full width, in the expanded view. */
  wide?: boolean;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(240);
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    loadEvidence(conversation, visual.evidence).then(
      (e) => live && setEvidence(e),
      (err: unknown) => live && setError(errorText(err, t('app.error'))),
    );
    return () => {
      live = false;
    };
  }, [conversation, visual.evidence]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!ref.current || event.source !== ref.current.contentWindow) return;
      const msg = event.data as { type?: string; height?: unknown } | null;
      if (answerScriptRequest(msg, ref.current.contentWindow!)) return;
      if (msg?.type === 'ready') setReady(true);
      if (msg?.type === 'height' && typeof msg.height === 'number') setHeight(Math.min(Math.max(msg.height, 80), wide ? 4000 : 900));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [wide]);

  useEffect(() => {
    if (!ready || !evidence) return;
    const data = shape(evidence, visual);
    // Bars lie down so every category name can be read; their height follows how many there are.
    const component =
      visual.kind === 'table'
        ? `<pt-table data="e" dense></pt-table>`
        : visual.kind === 'bar'
          ? `<pt-bar-chart data="e" x="${attr(visual.x)}" y="${attr(visual.y.join(','))}" orientation="horizontal" height="${Math.min(640, 70 + 28 * data.rows.length * Math.max(1, visual.y.length * 0.7))}"></pt-bar-chart>`
          : `<pt-line-chart data="e" x="${attr(visual.x)}" y="${attr(visual.y.join(','))}" height="${wide ? 360 : 220}"></pt-line-chart>`;
    ref.current?.contentWindow?.postMessage(
      {
        type: 'render',
        html: `<section data-block="v">${component}</section>`,
        data: { e: data },
        filters: {},
        theme: document.documentElement.dataset['theme'] === 'dark' ? 'dark' : 'light',
        locale: frameLocale(locale),
        language: currentLanguage(),
        // As tall as this view shows it; a longer table scrolls inside, its paging and Show more in reach.
        maxHeight: wide ? 4000 : 900,
      },
      '*',
    );
  }, [ready, evidence, visual, locale, wide]);

  if (error) return <ErrorText small>{error}</ErrorText>;
  // Far down a long conversation, a frame loads when it comes near the screen.
  return <iframe ref={ref} className="ana-frame" title={visual.title} sandbox="allow-scripts" loading="lazy" src="/frame?plugins=core" style={{ height }} />;
}

/**
 * One table or chart of the conversation's evidence, with its title and
 * evidence, a way to pin it to a dashboard and one to see it larger: in an
 * analysis answer, or on its own in the chat (show_visual).
 */
export function VisualCard(props: {
  conversation: string;
  visual: Answer['visuals'][number];
  locale?: string | undefined;
  onEvidence: (id: string) => void;
  dashboard?: string | undefined;
  tab?: string | undefined;
  onPinned?: ((change: ChatChange) => void) | undefined;
  readOnly?: boolean | undefined;
}) {
  const { conversation, visual: v, locale } = props;
  const [pinning, setPinning] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const active = useTabActive();
  return (
    <figure className="ana-visual">
      <figcaption>
        <span>
          {v.title}{' '}
          <span className="ana-chips">
            <EvidenceChip id={v.evidence} onOpen={props.onEvidence} />
          </span>
        </span>
        <span className="row">
          {!props.readOnly && (
            <button type="button" className="btn btn-small btn-ghost" aria-expanded={pinning} onClick={() => setPinning(!pinning)}>
              {t('ana.pin.short')}
            </button>
          )}
          <button type="button" className="btn btn-small btn-ghost" onClick={() => setExpanded(true)}>
            {t('ana.expand')}
          </button>
          <button
            type="button"
            className="btn btn-small btn-ghost"
            title={t('ana.csv.title')}
            onClick={() =>
              void loadEvidence(conversation, v.evidence).then(
                (e) => {
                  const data = shape(e, v);
                  downloadText(toCsv(data.columns, data.rows), fileName(v.title, 'csv'), 'text/csv');
                },
                () => undefined,
              )
            }
          >
            CSV
          </button>
        </span>
      </figcaption>
      {pinning && <PinMenu conversation={conversation} visual={v} current={props.dashboard} currentTab={props.tab} onPinned={props.onPinned} onClose={() => setPinning(false)} />}
      <VisualFrame conversation={conversation} visual={v} locale={locale} />
      {expanded && (
        <Dialog onClose={() => setExpanded(false)} label={v.title} active={active}>
          <div className="modal-head">
            <h2>
              {v.title}{' '}
              <span className="ana-chips">
                <EvidenceChip id={v.evidence} onOpen={props.onEvidence} />
              </span>
            </h2>
            <button type="button" className="btn" onClick={() => setExpanded(false)} data-autofocus>
              {t('ana.evidence.close')}
            </button>
          </div>
          <div className="modal-body">
            <VisualFrame conversation={conversation} visual={v} locale={locale} wide />
          </div>
        </Dialog>
      )}
    </figure>
  );
}

/** Copy an answer, or save it as a markdown file. */
export function AnswerActions({ text, name }: { text: string; name: string }) {
  return (
    <div className="answer-actions">
      <CopyButton text={text} label={t('chat.copyAnswer')} />
      <button type="button" className="btn btn-small btn-ghost" onClick={() => downloadText(text, fileName(name, 'md'), 'text/markdown')}>
        {t('chat.downloadAnswer')}
      </button>
    </div>
  );
}

export function EvidenceChip({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  return (
    <button type="button" className="ana-chip" onClick={() => onOpen(id)} title={t('ana.evidence.open', { id })}>
      {id}
    </button>
  );
}

/** What a piece of evidence asked and what it returned: the query, its parameters and the rows. */
/** A tool of one of the team's applications (app_<application>__<tool>): which application and tool, or null. */
export { appToolOf };

export function EvidenceBody({ conversation, id }: { conversation: string; id: string }) {
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setEvidence(null);
    setError('');
    loadEvidence(conversation, id).then(
      (e) => live && setEvidence(e),
      (err: unknown) => live && setError(errorText(err, t('app.error'))),
    );
    return () => {
      live = false;
    };
  }, [conversation, id]);
  const input = evidence?.input ?? {};
  // What one of the team's applications answered: its arguments are not a query.
  const fromApp = evidence ? appToolOf(evidence.tool) : null;
  const sql = !fromApp && typeof input['sql'] === 'string' ? input['sql'] : null;
  const dataset = !fromApp && typeof input['name'] === 'string' ? input['name'] : null;
  const params = fromApp ? input : input['params'] && typeof input['params'] === 'object' ? (input['params'] as Record<string, unknown>) : null;
  const rows = evidence?.rows.slice(0, 100) ?? [];
  if (error) return <ErrorText>{error}</ErrorText>;
  if (!evidence) return <p className="muted">{t('app.loading')}</p>;
  return (
    <div className="evidence stack">
      {evidence.origin && (
        <p className="small evidence-origin">
          {t('ana.evidence.from', { title: evidence.origin.title, owner: evidence.origin.owner, id: evidence.origin.evidence, when: relativeTime(evidence.origin.at) })}
        </p>
      )}
      <p className="muted small">
        {fromApp ? t('ana.evidence.app', { app: fromApp.app, tool: fromApp.tool }) : dataset ? t('ana.evidence.dataset', { dataset }) : t('ana.evidence.query')}
      </p>
      {sql && <pre className="sel-sql">{sql}</pre>}
      <div className="row">
        {sql && <CopyButton text={sql} label={t('ana.evidence.copy')} />}
        <button type="button" className="btn btn-small" onClick={() => downloadText(toCsv(evidence.columns, evidence.rows), fileName(`evidence-${id}`, 'csv'), 'text/csv')}>
          {t('ana.csv.download')}
        </button>
      </div>
      {params && Object.keys(params).length > 0 && (
        <p className="muted small">
          {t(fromApp ? 'ana.evidence.args' : 'sel.params')}{' '}
          {Object.entries(params)
            .map(([k, v]) => `${k} = ${typeof v === 'string' ? v : JSON.stringify(v)}`)
            .join(' · ')}
        </p>
      )}
      <p className="subhead">{t('ana.evidence.result', { n: evidence.rows.length })}</p>
      <div className="table-wrap">
        <table className="admin-table drill-table">
          <thead>
            <tr>
              {evidence.columns.map((c) => (
                <th key={c.name}>{c.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {evidence.columns.map((c, j) => (
                  <td key={c.name}>{r[j] === null || r[j] === undefined ? '–' : String(r[j])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(evidence.truncated || evidence.rows.length > rows.length) && <p className="muted small">{t('ana.evidence.partial', { n: rows.length })}</p>}
    </div>
  );
}

/** A piece of evidence over the page, where there is no side panel for it. */
export function EvidenceDialog({ conversation, id, onClose }: { conversation: string; id: string; onClose: () => void }) {
  const active = useTabActive();
  return (
    <Dialog onClose={onClose} labelledBy="evidence-title" active={active}>
      <div className="modal-head">
        <h2 id="evidence-title">{t('ana.evidence.title', { id })}</h2>
        <button type="button" className="btn" onClick={onClose} data-autofocus>
          {t('ana.evidence.close')}
        </button>
      </div>
      <div className="modal-body">
        <EvidenceBody conversation={conversation} id={id} />
      </div>
    </Dialog>
  );
}

/** Choose a dashboard (and tab) and pin a table or chart of the answer to its draft. */
function PinMenu({
  conversation,
  visual,
  current,
  currentTab,
  onPinned,
  onClose,
}: {
  conversation: string;
  visual: Answer['visuals'][number];
  current?: string | undefined;
  currentTab?: string | undefined;
  onPinned?: ((change: ChatChange) => void) | undefined;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [dashboards, setDashboards] = useState<DashboardSummary[] | null>(null);
  const [name, setName] = useState(current ?? '');
  const [tabs, setTabs] = useState<{ id: string; label: string }[]>([]);
  const [tab, setTab] = useState(currentTab ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ dashboard: string; title: string; version: number } | null>(null);

  useEffect(() => {
    api.dashboards('all', '').then(
      (r) => {
        const editable = r.dashboards.filter((d) => d.can_edit);
        setDashboards(editable);
        // The dashboard on screen when it is one the person can edit, else the first that is.
        setName((now) => (editable.some((d) => d.name === now) ? now : (editable[0]?.name ?? '')));
      },
      (err: unknown) => setError(errorText(err, t('app.error'))),
    );
  }, []);

  useEffect(() => {
    if (!name) return;
    let live = true;
    api.dashboard(name, 'draft').then(
      (d) => {
        if (!live) return;
        const list = d.doc.tabs ?? [];
        setTabs(list);
        setTab((t) => (list.some((x) => x.id === t) ? t : (list[0]?.id ?? '')));
      },
      () => live && setTabs([]),
    );
    return () => {
      live = false;
    };
  }, [name]);

  const pin = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await chat.pin(conversation, { dashboard: name, ...(tab ? { tab } : {}), visual });
      const title = dashboards?.find((d) => d.name === name)?.title ?? name;
      setDone({ dashboard: name, title, version: r.version });
      onPinned?.({ dashboard: name, title, from: r.from, to: r.version, blocks: { added: [r.block], changed: [], removed: [], settings: true } });
    } catch (err) {
      setError(errorText(err, t('app.error')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ana-pin" role="group" aria-label={t('ana.pin')}>
      <strong>{t('ana.pin')}</strong>
      {done ? (
        <>
          <p className="small">{t('ana.pin.done', { title: done.title, n: done.version })}</p>
          <div className="row end">
            {done.dashboard !== current && (
              <button type="button" className="btn btn-small btn-primary" onClick={() => navigate(`/d/${encodeURIComponent(done.dashboard)}?version=draft`, { tab: 'focus' })}>
                {t('ana.pin.open')}
              </button>
            )}
            <button type="button" className="btn btn-small" onClick={onClose}>
              {t('ana.evidence.close')}
            </button>
          </div>
        </>
      ) : dashboards && dashboards.length === 0 ? (
        <p className="muted small">{t('ana.pin.none')}</p>
      ) : (
        <>
          <label className="field">
            <span>{t('ana.pin.dashboard')}</span>
            <select value={name} onChange={(e) => setName(e.target.value)} disabled={!dashboards}>
              {(dashboards ?? []).map((d) => (
                <option key={d.name} value={d.name}>
                  {d.title}
                </option>
              ))}
            </select>
          </label>
          {tabs.length > 0 && (
            <label className="field">
              <span>{t('ana.pin.tab')}</span>
              <select value={tab} onChange={(e) => setTab(e.target.value)}>
                {tabs.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="muted small">{t('ana.pin.hint')}</p>
          <ErrorText small>{error}</ErrorText>
          <div className="row end">
            <button type="button" className="btn btn-small" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-small btn-primary" onClick={() => void pin()} disabled={busy || !name}>
              {busy ? t('ana.pin.busy') : t('ana.pin.confirm')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function Confidence({ level }: { level: string }) {
  const c = (Object.hasOwn(CONFIDENCE, level) ? CONFIDENCE[level] : undefined) ?? CONFIDENCE['inconclusive']!;
  const kind = Object.hasOwn(CONFIDENCE, level) ? level : 'inconclusive';
  return (
    <span className={`ana-confidence ${kind}`}>
      <Icon icon={c.icon} />
      {t(c.label)}
    </span>
  );
}

/** How sure a finding is: a word and a mark, not a colour alone. */
const CONFIDENCE: Record<string, { label: MessageKey; icon: LucideIcon }> = {
  confirmed: { label: 'ana.confidence.confirmed', icon: CircleCheck },
  likely: { label: 'ana.confidence.likely', icon: CircleAlert },
  inconclusive: { label: 'ana.confidence.inconclusive', icon: CircleHelp },
};

/** An answer draws again only when it, or what it is shown with, changes: not with every word streamed after it. */
/**
 * Whether an answer was useful, from whoever reads it: their thumb up or
 * down (pressed again, taken back), a note if they want to say why, the
 * counts, and the notes of the others.
 */
function AnswerRating({ conversation, turn, initial }: { conversation: string; turn: number; initial: RatingSummary }) {
  const [rating, setRating] = useState(initial);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState(initial.mine?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (value: 1 | -1 | null, withNote?: string) => {
    setBusy(true);
    setError('');
    try {
      setRating(await chat.rate(conversation, turn, value, withNote));
      return true;
    } catch (err) {
      setError(errorText(err, t('app.error')));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const pick = async (value: 1 | -1) => {
    const next = rating.mine?.rating === value ? null : value;
    if (!(await send(next, next !== null && note.trim() ? note.trim() : undefined))) return;
    setNoting(next !== null);
    if (next === null) setNote('');
  };
  return (
    <div className="ana-rating">
      <div className="row">
        <span className="muted small">{t('ana.rate.ask')}</span>
        <button type="button" className="btn btn-small btn-ghost" aria-pressed={rating.mine?.rating === 1} disabled={busy} aria-label={t('ana.rate.up', { n: rating.up })} onClick={() => void pick(1)}>
          <Icon icon={ThumbsUp} />
          {rating.up > 0 && <span>{rating.up}</span>}
        </button>
        <button type="button" className="btn btn-small btn-ghost" aria-pressed={rating.mine?.rating === -1} disabled={busy} aria-label={t('ana.rate.down', { n: rating.down })} onClick={() => void pick(-1)}>
          <Icon icon={ThumbsDown} />
          {rating.down > 0 && <span>{rating.down}</span>}
        </button>
      </div>
      {noting && rating.mine && (
        <form
          className="row ana-rate-note"
          onSubmit={(e) => {
            e.preventDefault();
            void send(rating.mine!.rating, note.trim() || undefined).then((ok) => ok && setNoting(false));
          }}
        >
          <input className="grow" maxLength={1000} value={note} placeholder={t(rating.mine.rating === 1 ? 'ana.rate.noteUp' : 'ana.rate.noteDown')} aria-label={t('ana.rate.note')} onChange={(e) => setNote(e.target.value)} />
          <button type="submit" className="btn btn-small" disabled={busy}>
            {t('ana.rate.save')}
          </button>
        </form>
      )}
      {rating.notes.length > 0 && (
        <ul className="ana-rate-notes">
          {rating.notes.map((n, i) => (
            <li key={i} className="small">
              <Icon icon={n.rating === 1 ? ThumbsUp : ThumbsDown} />
              <span>
                <strong>{n.name}:</strong> {n.note}
              </span>
            </li>
          ))}
        </ul>
      )}
      <ErrorText small>{error}</ErrorText>
    </div>
  );
}

export const AnalysisAnswer = memo(function AnalysisAnswer({
  answer,
  conversation,
  locale,
  onEvidence,
  dashboard,
  tab,
  onPinned,
  turn,
  rating,
  readOnly = false,
  onAsk,
}: {
  answer: Answer;
  conversation: string;
  locale?: string | undefined;
  onEvidence: (id: string) => void;
  /** The dashboard on screen, offered first when pinning. */
  dashboard?: string | undefined;
  tab?: string | undefined;
  onPinned?: ((change: ChatChange) => void) | undefined;
  /** The turn it answered, and what its readers thought of it: with both, it can be rated. */
  turn?: number | undefined;
  rating?: RatingSummary | undefined;
  /** Someone else's investigation, shared with the team: nothing of it is pinned to a dashboard. */
  readOnly?: boolean | undefined;
  /** Puts a question in the box, to ask next. */
  onAsk?: ((text: string) => void) | undefined;
}) {
  const chips = (ids: string[]) =>
    ids.length > 0 && (
      <span className="ana-chips">
        {ids.map((id) => (
          <EvidenceChip key={id} id={id} onOpen={onEvidence} />
        ))}
      </span>
    );
  return (
    <article className="ana-answer">
      {/* A scheduled question's condition: whether it held (with the warning sign: its email went) and why. */}
      {answer.alert && (
        <p className={`ana-alert small${answer.alert.holds ? ' holds' : ''}`}>
          {answer.alert.holds && <Icon icon={TriangleAlert} />}
          <span>{t(answer.alert.holds ? 'ana.alert.holds' : 'ana.alert.not', { why: answer.alert.why })}</span>
        </p>
      )}
      <p className="ana-conclusion">{answer.conclusion}</p>
      {answer.visuals.map((v, i) => (
        <VisualCard key={i} conversation={conversation} visual={v} locale={locale} onEvidence={onEvidence} dashboard={dashboard} tab={tab} onPinned={onPinned} readOnly={readOnly} />
      ))}
      {answer.findings.length > 0 && (
        <section>
          <h3 className="ana-head">{t('ana.findings')}</h3>
          <ul className="ana-list">
            {answer.findings.map((f, i) => (
              <li key={i}>
                <Confidence level={f.confidence} /> {f.text} {chips(f.evidence)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {answer.ruled_out.length > 0 && (
        <section>
          <h3 className="ana-head">{t('ana.ruledOut')}</h3>
          <ul className="ana-list">
            {answer.ruled_out.map((r, i) => (
              <li key={i}>
                <strong>{/[.!?…]$/.test(r.explanation.trim()) ? r.explanation : `${r.explanation}.`}</strong> {r.why} {chips(r.evidence)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {answer.unverified.length > 0 && (
        <section>
          <h3 className="ana-head">{t('ana.unverified')}</h3>
          <ul className="ana-list">
            {answer.unverified.map((u, i) => (
              <li key={i}>{u}</li>
            ))}
          </ul>
        </section>
      )}
      {answer.next_step && (
        <section>
          <h3 className="ana-head">{t('ana.nextStep')}</h3>
          <p>{answer.next_step}</p>
          {onAsk && !readOnly && (
            <button type="button" className="btn btn-small" onClick={() => onAsk(answer.next_step)}>
              {t('ana.askThis')}
            </button>
          )}
        </section>
      )}
      {onAsk && !readOnly && (answer.follow_ups?.length ?? 0) > 0 && (
        <div className="ana-followups" role="group" aria-label={t('ana.followUps')}>
          {answer.follow_ups!.map((q) => (
            <button key={q} type="button" className="chat-suggest" onClick={() => onAsk(q)}>
              {q}
            </button>
          ))}
        </div>
      )}
      <AnswerActions text={answerToMarkdown(answer)} name={answer.conclusion} />
      {turn !== undefined && rating && <AnswerRating conversation={conversation} turn={turn} initial={rating} />}
    </article>
  );
});
