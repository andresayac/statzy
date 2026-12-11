import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, useId } from 'react';
import { BadgeCheck, Play, Plus, Sparkles, Trash2, TriangleAlert } from 'lucide-react';
import { api, datasets, errorText, PARAM_TYPES, type DatasetDetail, type ParamDeclaration, type ParamType, type QueryPreview, type SchemaCheck, type TeamData } from '../api';
import { plural, relativeTime, t } from '../i18n';
import { lineDiff } from '../lib/line-diff';
import { Link, useLocation, useNavigate } from '../router';
import { useTabTitle, useUnsaved } from '../tabs';
import { Breadcrumbs, ErrorText, formatDay, Icon, LoadFailed, Notice, PageLoading, useAction, useLoad } from '../ui';

/** A dataset's name: lowercase letters, digits and underscores, starting with a letter (as the server checks it). */
const NAME = /^[a-z][a-z0-9_]{0,62}$/;
/** Rows a run shows: enough to judge a query. */
const PREVIEW_ROWS = 100;
/** Characters of the query sent to the assistant along with its error. */
const ASK_SQL_CHARS = 4000;

/** What a parameter's default looks like for its type, as the box's hint. */
const EXAMPLES: Record<ParamType, string> = {
  string: '',
  int: '10',
  float: '1.5',
  date: '2026-11-30',
  datetime: '2026-11-30 14:00:00',
  bool: 'true',
  'string[]': 'a, b',
  'int[]': '1, 2',
  'float[]': '1.5, 2',
};

/** A parameter as the form holds it: its default as typed. */
interface ParamRow {
  key: number;
  name: string;
  type: ParamType;
  value: string;
  description: string;
  required?: boolean | undefined;
  /** The declaration as it was read, for a saved dataset: what the person does not change goes back as it was. */
  original?: ParamDeclaration | undefined;
}

interface Form {
  name: string;
  description: string;
  connection: string;
  sql: string;
  params: ParamRow[];
}

/** A number as it is saved: an integer past 2^53 stays its digits, which the server keeps exact; text that is no number stays text. */
function toNumber(type: ParamType, s: string): number | string {
  const n = Number(s);
  if (!Number.isFinite(n)) return s;
  if (type.startsWith('int') && /^-?\d+$/.test(s) && !Number.isSafeInteger(n)) return s;
  return n;
}

/** A typed default as its value: numbers, true or false, lists split at commas; empty is none (null). */
function toValue(type: ParamType, text: string): ParamDeclaration['default'] {
  const s = text.trim();
  if (!s) return null;
  if (type.endsWith('[]')) {
    const items = s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    return type === 'string[]' ? items : items.map((x) => toNumber(type, x));
  }
  if (type === 'int' || type === 'float') return toNumber(type, s);
  if (type === 'bool') return s === 'true' ? true : s === 'false' ? false : s;
  return s;
}

function toText(value: ParamDeclaration['default']): string {
  if (value === null || value === undefined) return '';
  return Array.isArray(value) ? value.join(', ') : String(value);
}

/**
 * The parameters to save. A default or description the person did not change goes back exactly as it was read: an
 * empty list stays an empty list (a query may read it as "all"), and a declaration untouched is the same declaration,
 * so saving only the description makes no new version.
 */
function declarations(rows: ParamRow[]): ParamDeclaration[] {
  return rows
    .filter((r) => r.name.trim())
    .map((r) => {
      const o = r.original;
      const keepDefault = o !== undefined && r.type === o.type && r.value === toText(o.default);
      const value = keepDefault ? o.default : toValue(r.type, r.value);
      const description = o !== undefined && r.description === (o.description ?? '') ? o.description : r.description.trim() || undefined;
      // No default typed: an optional filter, read with a Nullable placeholder.
      const required = !keepDefault && value === null ? false : r.required;
      return {
        name: r.name.trim(),
        type: r.type,
        ...(description !== undefined ? { description } : {}),
        ...(value !== undefined ? { default: value } : {}),
        ...(required !== undefined ? { required } : {}),
      };
    });
}

let rowKeys = 0;
const rowOf = (p?: ParamDeclaration): ParamRow => ({
  key: ++rowKeys,
  name: p?.name ?? '',
  type: p?.type ?? 'string',
  value: toText(p?.default),
  description: p?.description ?? '',
  required: p?.required,
  original: p,
});

const formOf = (detail: DatasetDetail | null, data: TeamData): Form => ({
  name: detail?.name ?? '',
  description: detail?.description ?? '',
  connection: detail?.connection ?? data.connections[0]?.name ?? '',
  sql: detail?.sql ?? '',
  params: (detail?.parameters ?? []).map(rowOf),
});

/** A cell of a preview, as text: lists and objects as JSON, nothing as a dash. */
const cellText = (v: unknown) => (v === null || v === undefined ? '–' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/**
 * A dataset written and fixed by hand: its query, parameters and description,
 * run to see its first rows (and its error as the assistant would get it), then
 * saved as a new version with what changed in front. The server applies the
 * same checks, limits and versions as the assistant's tools. Viewers read it.
 * `name` null: a new dataset.
 */
export function DatasetEditor({ name }: { name: string | null }) {
  const uid = useId();
  const go = useNavigate();
  const { query } = useLocation();
  const { data, error, reload } = useLoad(() => Promise.all([api.teamData(), name ? datasets.get(name) : Promise.resolve(null)]), [name]);
  const [team, detail] = data ?? [null, null];
  const [form, setForm] = useState<Form | null>(null);
  const [preview, setPreview] = useState<QueryPreview | null>(null);
  const [failure, setFailure] = useState('');
  const [running, setRunning] = useState(false);
  const runs = useRef(0);
  // A dataset just created comes here with ?created: it says so.
  const [done, setDone] = useState(() => (name && query.has('created') ? t('dsEditor.saved.created', { name }) : ''));
  const save = useAction();
  useTabTitle(name ?? t('dsEditor.new'));

  // The form starts from the dataset as saved, once it is read (and again after a save reads it anew).
  useEffect(() => {
    if (team) setForm(formOf(detail, team));
  }, [team, detail]);

  const diff = useMemo(() => (detail && form && form.sql !== detail.sql ? lineDiff(detail.sql, form.sql) : null), [detail, form]);
  // A query typed and not saved: closing the tab asks first. A saved one is the start again (detail follows it).
  const markSaved = useUnsaved(Boolean(form) && (detail ? form!.sql !== detail.sql || form!.description !== detail.description : Boolean(form!.sql.trim() || form!.name.trim())));

  if (error) return <LoadFailed error={error} retry={reload} compact={false} />;
  if (!team || !form) return <PageLoading />;
  const canEdit = detail ? detail.can_edit : team.can_edit;
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const setParam = (key: number, patch: Partial<ParamRow>) => set({ params: form.params.map((p) => (p.key === key ? { ...p, ...patch } : p)) });

  const run = async () => {
    const mine = ++runs.current;
    setRunning(true);
    setFailure('');
    try {
      const params = Object.fromEntries(declarations(form.params).map((p) => [p.name, p.default ?? null]));
      const out = await datasets.preview({
        sql: form.sql,
        ...(form.connection ? { connection: form.connection } : {}),
        ...(Object.keys(params).length ? { params } : {}),
        max_rows: PREVIEW_ROWS,
      });
      if (mine !== runs.current) return;
      setPreview(out);
    } catch (err) {
      if (mine !== runs.current) return;
      setPreview(null);
      setFailure(errorText(err));
    } finally {
      if (mine === runs.current) setRunning(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const target = detail?.name ?? form.name.trim();
    setDone('');
    void save.run(async () => {
      const saved = await datasets.save(target, {
        description: form.description,
        sql: form.sql,
        parameters: declarations(form.params),
        ...(form.connection ? { connection: form.connection } : {}),
        // A new dataset never replaces one of the same name (someone may have made it meanwhile).
        ...(detail ? {} : { create: true }),
      });
      const said =
        saved.status === 'created'
          ? t('dsEditor.saved.created', { name: saved.name })
          : detail && saved.version === detail.version
            ? t('dsEditor.saved.same', { n: saved.version })
            : t('dsEditor.saved.updated', { n: saved.version });
      setDone(saved.note ? `${said} ${saved.note}` : said);
      markSaved();
      if (!detail) go(`/data/dataset/${encodeURIComponent(saved.name)}?created`, { replace: true });
      else await reload();
    });
  };

  // Ctrl or Cmd + Enter runs the query, as in most query editors.
  const onSqlKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (form.sql.trim() && !running) void run();
    }
  };

  const ask = `/assistant?q=${encodeURIComponent(
    t(detail ? 'dsEditor.ask.named' : 'dsEditor.ask.new', {
      name: detail?.name ?? form.name,
      error: failure,
      sql: form.sql.length > ASK_SQL_CHARS ? `${form.sql.slice(0, ASK_SQL_CHARS)}…` : form.sql,
    }),
  )}`;
  const changed = detail !== null && form.sql !== detail.sql;
  // A new dataset's name: one the team already has would be that dataset, not a new one.
  const nameTaken = detail === null && team.datasets.some((d) => d.name === form.name.trim());
  const nameOk = detail !== null || (NAME.test(form.name.trim()) && !nameTaken);
  // Nothing to save: the query, description and parameters are as saved.
  const unchanged =
    detail !== null &&
    !changed &&
    form.description === detail.description &&
    form.connection === detail.connection &&
    JSON.stringify(declarations(form.params)) === JSON.stringify(declarations(detail.parameters.map(rowOf)));

  return (
    <section className="page wide query-editor">
      <Breadcrumbs items={[{ label: t('nav.data'), href: '/data' }, { label: t('data.tab.datasets'), href: '/data' }, { label: detail?.name ?? t('dsEditor.new') }]} />
      <div className="page-head">
        <div>
          <h1>
            {detail ? <code>{detail.name}</code> : t('dsEditor.new')}
            {detail?.certified && (
              <span className="tag good" title={t('team.datasets.certifiedBy', { who: detail.certified_by ?? '–', when: detail.certified_at ? relativeTime(detail.certified_at) : '' })}>
                <Icon icon={BadgeCheck} />
                {t('data.certified')}
              </span>
            )}
          </h1>
          <p className="muted">
            {detail
              ? `${t('dsEditor.version', { n: detail.version })} · ${detail.connection} · ${relativeTime(detail.updated_at)}`
              : t('dsEditor.newIntro')}
          </p>
        </div>
      </div>

      {detail && (
        <p className="small">
          <strong>{t('dsEditor.readBy')}</strong>{' '}
          {detail.used_by.length === 0
            ? t('dsEditor.readByNone')
            : detail.used_by.map((d, i) => (
                <span key={d.name}>
                  {i > 0 ? ', ' : ''}
                  <Link href={`/d/${encodeURIComponent(d.name)}`}>{d.title}</Link>
                </span>
              ))}
        </p>
      )}
      {!canEdit && <Notice live={false}>{t('dsEditor.readOnly')}</Notice>}
      {done && <Notice tone="good" onClose={() => setDone('')}>{done}</Notice>}

      <form className="qe-form" onSubmit={submit}>
        {!detail && (
          <div className="field">
            <label htmlFor={`${uid}-ds-name`}>{t('dsEditor.name')}</label>
            <input id={`${uid}-ds-name`} className="qe-mono" required autoFocus value={form.name} pattern="[a-z][a-z0-9_]*" maxLength={63} spellCheck={false} onChange={(e) => set({ name: e.target.value })} aria-describedby={`${uid}-ds-name-hint`} />
            <span id={`${uid}-ds-name-hint`} className="hint">
              {t('dsEditor.nameHint')}
            </span>
            {nameTaken && (
              <ErrorText small>
                {t('dsEditor.nameTaken', { name: form.name.trim() })} <Link href={`/data/dataset/${encodeURIComponent(form.name.trim())}`}>{t('dsEditor.openTaken')}</Link>
              </ErrorText>
            )}
          </div>
        )}
        <div className="qe-row">
          <label className="field grow">
            <span>{t('dsEditor.description')}</span>
            <input value={form.description} maxLength={4000} disabled={!canEdit} placeholder={t('dsEditor.descriptionHint')} onChange={(e) => set({ description: e.target.value })} />
          </label>
          <label className="field">
            <span>{t('dsEditor.connection')}</span>
            <select value={form.connection} disabled={!canEdit} onChange={(e) => set({ connection: e.target.value })}>
              {team.connections.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="field qe-sql">
          <label htmlFor={`${uid}-qe-sql`}>{t('dsEditor.sql')}</label>
          <textarea
            id={`${uid}-qe-sql`}
            value={form.sql}
            rows={14}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            readOnly={!canEdit}
            onChange={(e) => set({ sql: e.target.value })}
            onKeyDown={onSqlKey}
            aria-describedby={`${uid}-ds-sql-hint`}
          />
          <span id={`${uid}-ds-sql-hint`} className="hint">
            {t('dsEditor.sqlHint')}
          </span>
        </div>

        <fieldset className="qe-params">
          <legend>{t('dsEditor.params')}</legend>
          {form.params.length === 0 && <p className="muted small">{t('dsEditor.param.none')}</p>}
          {form.params.length > 0 && (
            <div className="qe-param-grid" role="group">
              <span className="qe-param-head">{t('dsEditor.param.name')}</span>
              <span className="qe-param-head">{t('dsEditor.param.type')}</span>
              <span className="qe-param-head">{t('dsEditor.param.default')}</span>
              <span className="qe-param-head">{t('dsEditor.param.description')}</span>
              <span />
              {form.params.map((p, i) => (
                <ParamFields key={p.key} row={p} index={i} disabled={!canEdit} onChange={(patch) => setParam(p.key, patch)} onRemove={() => set({ params: form.params.filter((x) => x.key !== p.key) })} />
              ))}
            </div>
          )}
          {canEdit && (
            <button type="button" className="btn btn-small btn-ghost" onClick={() => set({ params: [...form.params, rowOf()] })}>
              <Icon icon={Plus} />
              {t('dsEditor.param.add')}
            </button>
          )}
        </fieldset>

        {canEdit && (
          <div className="qe-actions">
            <button type="button" className="btn" disabled={running || !form.sql.trim()} onClick={() => void run()} title={t('dsEditor.runKeys')}>
              <Icon icon={Play} />
              {running ? t('dsEditor.running') : t('dsEditor.run')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={save.busy || !form.sql.trim() || !nameOk || unchanged}>
              {detail ? t('dsEditor.save.version') : t('dsEditor.save.new')}
            </button>
          </div>
        )}
        {changed && detail?.certified && (
          <p className="small warn-text">
            <Icon icon={TriangleAlert} />
            {t('dsEditor.warnCertified')}
          </p>
        )}
        {changed && detail && detail.used_by.length > 0 && <p className="small muted">{t('dsEditor.warnUsed')}</p>}
        <ErrorText>{save.error}</ErrorText>
      </form>

      {changed && (
        <section className="qe-diff-wrap" aria-label={t('dsEditor.changes')}>
          <h2 className="qe-h2">{t('dsEditor.changes')}</h2>
          {diff === null ? (
            <p className="muted small">{t('dsEditor.tooLong')}</p>
          ) : (
            <pre className="qe-diff">
              {diff.map((line, i) => (
                <span key={i} className={line.kind}>
                  {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}
                  {line.text}
                </span>
              ))}
            </pre>
          )}
        </section>
      )}

      {detail && <ColumnNotes key={`${detail.name}:${detail.version}`} detail={detail} canEdit={canEdit} onSaved={reload} />}
      {detail && <FreshnessSection key={`${detail.name}:fresh`} detail={detail} canEdit={canEdit} />}
      {detail && <SchemaSection key={`${detail.name}:schema`} detail={detail} canEdit={canEdit} />}

      {canEdit && (
        <section className="qe-preview" aria-label={t('dsEditor.preview')} aria-busy={running}>
          <h2 className="qe-h2">{t('dsEditor.preview')}</h2>
          {failure ? (
            <ErrorText
              action={
                <Link href={ask} className="btn btn-small">
                  <Icon icon={Sparkles} />
                  {t('dsEditor.askAssistant')}
                </Link>
              }
            >
              {failure}
            </ErrorText>
          ) : !preview ? (
            <p className="muted small">{t('dsEditor.previewEmpty')}</p>
          ) : (
            <>
              <p className="muted small">
                {plural(preview.row_count, 'dsEditor.rows.one', 'dsEditor.rows.other')} · {t('dsEditor.took', { ms: preview.elapsed_ms })}
                {preview.truncated ? ` · ${t('dsEditor.truncated')}` : ''}
              </p>
              {preview.row_count === 0 ? (
                <p className="muted small">{t('dsEditor.noRows')}</p>
              ) : (
                <div className="chat-table-wrap qe-preview-table">
                  <table className="chat-table">
                    <thead>
                      <tr>
                        {preview.columns.map((c) => (
                          <th key={c.name} title={c.type}>
                            {c.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((row, i) => (
                        <tr key={i}>
                          {row.map((v, j) => (
                            <td key={j} className={typeof v === 'number' ? 'num' : undefined}>
                              {cellText(v)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </section>
  );
}

/**
 * The dataset's dictionary: what each output column means, for the people who read its rows and for the
 * assistant. Notes the assistant suggested wait under their column until someone uses or drops them.
 */
function ColumnNotes({ detail, canEdit, onSaved }: { detail: DatasetDetail; canEdit: boolean; onSaved: () => Promise<unknown> | void }) {
  const uid = useId();
  const start = useMemo(() => Object.fromEntries(detail.columns.map((c) => [c.name, c.note ?? ''])), [detail]);
  const [notes, setNotes] = useState<Record<string, string>>(start);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [saved, setSaved] = useState('');
  const save = useAction();
  const suggested = Object.entries(detail.suggested_notes ?? {}).filter(([column]) => !dismissed.includes(column) && detail.columns.some((c) => c.name === column));
  const changed = Object.keys(notes).filter((column) => (notes[column] ?? '').trim() !== (start[column] ?? '').trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSaved('');
    void save.run(async () => {
      await datasets.notes(detail.name, {
        notes: Object.fromEntries(changed.map((column) => [column, notes[column]?.trim() ? notes[column]!.trim() : null])),
        ...(dismissed.length ? { dismiss: dismissed } : {}),
      });
      setSaved(t('dsEditor.notes.saved'));
      await onSaved();
    });
  };
  return (
    <section className="qe-notes" aria-labelledby={`${uid}-notes`}>
      <h2 className="qe-h2" id={`${uid}-notes`}>
        {t('dsEditor.notes.title')}
      </h2>
      <p className="muted small">{t('dsEditor.notes.intro')}</p>
      {suggested.length > 0 && canEdit && (
        <p className="small">
          {t('dsEditor.notes.suggested', { n: suggested.length })}{' '}
          <button
            type="button"
            className="btn btn-small"
            onClick={() => setNotes((now) => ({ ...now, ...Object.fromEntries(suggested.filter(([column]) => !(now[column] ?? '').trim()).map(([column, note]) => [column, note])) }))}
          >
            {t('dsEditor.notes.useAll')}
          </button>
        </p>
      )}
      <form className="qe-notes-list" onSubmit={submit}>
        {detail.columns.map((c) => {
          const suggestion = suggested.find(([column]) => column === c.name)?.[1];
          return (
            <div key={c.name} className="qe-note">
              <label htmlFor={`${uid}-note-${c.name}`} className="qe-note-name">
                <code>{c.name}</code> <span className="muted small">{c.type}</span>
              </label>
              {canEdit ? (
                <input
                  id={`${uid}-note-${c.name}`}
                  value={notes[c.name] ?? ''}
                  maxLength={300}
                  placeholder={t('dsEditor.notes.placeholder')}
                  onChange={(e) => setNotes((now) => ({ ...now, [c.name]: e.target.value }))}
                />
              ) : (
                <span>{c.note ?? <span className="muted">{t('dsEditor.notes.none')}</span>}</span>
              )}
              {suggestion && canEdit && suggestion !== notes[c.name] && (
                <p className="qe-note-suggestion small">
                  <Icon icon={Sparkles} />
                  <span>{suggestion}</span>
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => setNotes((now) => ({ ...now, [c.name]: suggestion }))}>
                    {t('dsEditor.notes.use')}
                  </button>
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => setDismissed((now) => [...now, c.name])}>
                    {t('dsEditor.notes.dismiss')}
                  </button>
                </p>
              )}
            </div>
          );
        })}
        {canEdit && (
          <div className="row">
            <button type="submit" className="btn btn-primary btn-small" disabled={save.busy || (!changed.length && !dismissed.length)}>
              {t('dsEditor.notes.save')}
            </button>
            <span className="muted small" role="status">
              {saved}
            </span>
          </div>
        )}
        <ErrorText>{save.error}</ErrorText>
      </form>
    </section>
  );
}

/** The hours a dataset's data may be expected within, as the server takes them. */
const WITHIN_HOURS = [1, 2, 6, 12, 24, 48, 72, 168] as const;

/** A newest value as people read it: a day as a day, a time as a day and time. */
function newestText(value: string | null): string {
  if (!value) return '–';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const at = new Date(day ? `${value}T00:00:00Z` : value.replace(' ', 'T'));
  if (Number.isNaN(at.getTime())) return value;
  return day ? formatDay(value) : at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * How fresh the dataset's data must be: which column dates its rows and within how many hours its newest row should
 * be. Checked every hour as whoever set it; a late one is said on the Data page, on its dashboards and to the assistant.
 */
function FreshnessSection({ detail, canEdit }: { detail: DatasetDetail; canEdit: boolean }) {
  const uid = useId();
  const times = detail.columns.filter((c) => /date|time/i.test(c.type));
  const [fresh, setFresh] = useState(detail.freshness ?? null);
  const [column, setColumn] = useState(detail.freshness?.column ?? times[0]?.name ?? '');
  const [hours, setHours] = useState<number>(detail.freshness?.within_hours ?? 24);
  const act = useAction();
  const status = fresh?.status && fresh.status !== 'checking' ? fresh.status : null;
  const said = !fresh
    ? t('fresh.off')
    : !status
      ? t('fresh.notYet')
      : status === 'failed'
        ? t('fresh.failed', { detail: fresh.detail ?? '' })
        : status === 'empty'
          ? t('fresh.empty')
          : t(status === 'late' ? 'fresh.late' : 'fresh.ok', { newest: newestText(fresh.newest), hours: fresh.within_hours });
  return (
    <section className="qe-notes" aria-labelledby={`${uid}-fresh`}>
      <h2 className="qe-h2" id={`${uid}-fresh`}>
        {t('fresh.title')}
      </h2>
      <p className="muted small">{t('fresh.intro')}</p>
      <p className={`small${status === 'late' || status === 'failed' || status === 'empty' ? ' warn-text' : ''}`} role="status">
        {(status === 'late' || status === 'failed' || status === 'empty') && <Icon icon={TriangleAlert} />}
        {said}
        {fresh?.checked_at && <span className="muted"> · {t('fresh.checked', { when: relativeTime(fresh.checked_at) })}</span>}
      </p>
      {canEdit &&
        (times.length === 0 ? (
          <p className="muted small">{t('fresh.noTimes')}</p>
        ) : (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void act.run(async () => setFresh((await datasets.freshness(detail.name, { column, within_hours: hours })).freshness));
            }}
          >
            <label className="field">
              <span>{t('fresh.column')}</span>
              <select value={column} onChange={(e) => setColumn(e.target.value)}>
                {times.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('fresh.within')}</span>
              <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                {WITHIN_HOURS.map((h) => (
                  <option key={h} value={h}>
                    {h < 24 ? t('fresh.hours', { n: h }) : t('fresh.days', { n: h / 24 })}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="btn btn-small btn-primary field-button" disabled={act.busy}>
              {fresh ? t('fresh.save') : t('fresh.start')}
            </button>
            {fresh && (
              <>
                <button
                  type="button"
                  className="btn btn-small field-button"
                  disabled={act.busy}
                  onClick={() => void act.run(async () => setFresh((await datasets.checkFreshness(detail.name)).freshness))}
                >
                  {t('fresh.checkNow')}
                </button>
                <button type="button" className="btn btn-small btn-ghost field-button" disabled={act.busy} onClick={() => void act.run(async () => setFresh((await datasets.freshness(detail.name, null)).freshness))}>
                  {t('fresh.stop')}
                </button>
              </>
            )}
          </form>
        ))}
      <ErrorText>{act.error}</ErrorText>
    </section>
  );
}

/**
 * Whether the dataset still gives the columns it was saved with: checked once a day while something reads it. What
 * changed is listed; saving the dataset again takes its columns as they are now.
 */
function SchemaSection({ detail, canEdit }: { detail: DatasetDetail; canEdit: boolean }) {
  const uid = useId();
  const [check, setCheck] = useState<SchemaCheck | null>(detail.schema ?? null);
  const act = useAction();
  const bad = check?.status === 'changed' || check?.status === 'failed';
  const said = !check
    ? t('schema.notYet')
    : check.status === 'ok'
      ? t('schema.ok')
      : check.status === 'failed'
        ? t('schema.failed', { detail: check.detail ?? '' })
        : check.status === 'billed'
          ? t('schema.billed')
          : check.status === 'unused'
            ? t('schema.unused')
            : t('schema.changed');
  return (
    <section className="qe-notes" aria-labelledby={`${uid}-schema`}>
      <h2 className="qe-h2" id={`${uid}-schema`}>
        {t('schema.title')}
      </h2>
      <p className="muted small">{t('schema.intro')}</p>
      <p className={`small${bad ? ' warn-text' : ''}`} role="status">
        {bad && <Icon icon={TriangleAlert} />}
        {said}
        {check?.checked_at && <span className="muted"> · {t('fresh.checked', { when: relativeTime(check.checked_at) })}</span>}
      </p>
      {check?.status === 'changed' && (
        <ul className="small schema-diff">
          {check.missing.length > 0 && <li>{t('schema.missing', { columns: check.missing.join(', ') })}</li>}
          {check.changed.map((c) => (
            <li key={c.name}>{t('schema.typeChanged', { column: c.name, was: c.was, now: c.now })}</li>
          ))}
          {check.added.length > 0 && <li className="muted">{t('schema.added', { columns: check.added.map((c) => c.name).join(', ') })}</li>}
        </ul>
      )}
      {check?.status === 'changed' && canEdit && <p className="muted small">{t('schema.fix')}</p>}
      {canEdit && check?.status !== 'billed' && (
        <div className="row">
          <button type="button" className="btn btn-small field-button" disabled={act.busy} onClick={() => void act.run(async () => setCheck((await datasets.checkSchema(detail.name)).schema))}>
            {act.busy ? t('schema.checking') : t('fresh.checkNow')}
          </button>
        </div>
      )}
      <ErrorText>{act.error}</ErrorText>
    </section>
  );
}

/** One parameter's boxes, in the grid of parameters. */
function ParamFields({ row, index, disabled, onChange, onRemove }: { row: ParamRow; index: number; disabled: boolean; onChange: (patch: Partial<ParamRow>) => void; onRemove: () => void }) {
  const label = (what: string) => `${what} ${index + 1}`;
  return (
    <>
      <input className="qe-mono" aria-label={label(t('dsEditor.param.name'))} value={row.name} disabled={disabled} spellCheck={false} maxLength={63} onChange={(e) => onChange({ name: e.target.value })} />
      <select aria-label={label(t('dsEditor.param.type'))} value={row.type} disabled={disabled} onChange={(e) => onChange({ type: e.target.value as ParamType })}>
        {PARAM_TYPES.map((type) => (
          <option key={type} value={type}>
            {type}
          </option>
        ))}
      </select>
      <input aria-label={label(t('dsEditor.param.default'))} value={row.value} disabled={disabled} placeholder={EXAMPLES[row.type]} spellCheck={false} onChange={(e) => onChange({ value: e.target.value })} />
      <input aria-label={label(t('dsEditor.param.description'))} value={row.description} disabled={disabled} maxLength={500} onChange={(e) => onChange({ description: e.target.value })} />
      {disabled ? (
        <span />
      ) : (
        <button type="button" className="btn btn-small btn-ghost" aria-label={t('dsEditor.param.remove', { name: row.name || String(index + 1) })} onClick={onRemove}>
          <Icon icon={Trash2} />
        </button>
      )}
    </>
  );
}
