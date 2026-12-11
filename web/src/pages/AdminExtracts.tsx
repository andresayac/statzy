import { Fragment, useEffect, useId, useState } from 'react';
import { CalendarClock, History, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { admin, EXTRACT_EVERY, EXTRACT_KEEP, EXTRACT_OVERLAP, type DatasetExtract, type ExtractMode } from '../api';
import { currentLanguage, plural, relativeTime, t } from '../i18n';
import { confirmAction, ErrorText, formatEvery, Icon, SettingsSection, useAction, useLoad, WarnTag, LoadFailed, StaleNotice } from '../ui';
import { useForm } from '../forms';

/**
 * Scheduled extracts (FUE-13): a team lead has a dataset saved on a schedule
 * into a table of imported files, as they may read it: each run added with
 * its time (a history of what only exists now), or replacing the table (a
 * copy of a slow source). The table is read like any imported one.
 */

/** How often the list is asked again while a run waits or goes on. */
const POLL_MS = 2_000;

export function Extracts({ team, datasets }: { team: string; datasets: string[] }) {
  const { data, error, reload } = useLoad(() => admin.extracts(team), [team]);
  const [adding, setAdding] = useState(false);
  // The incremental extract being read again from a value, and that value.
  const [rereading, setRereading] = useState<{ id: string; from: string } | null>(null);
  const action = useAction();
  // Runs go on in the background: while one waits or runs, the list is asked again until it ends.
  const pending = data?.extracts.some((e) => e.run_state) ?? false;
  useEffect(() => {
    if (!pending) return;
    const again = setTimeout(() => void reload(), POLL_MS);
    return () => clearTimeout(again);
  }, [pending, data, reload]);
  if (!data) return error ? <LoadFailed error={error} retry={reload} /> : null;
  const lang = currentLanguage();
  const act = (work: () => Promise<unknown>) =>
    void action.run(async () => {
      await work();
      await reload();
    });
  return (
    <SettingsSection
      wide
      title={plural(data.extracts.length, 'sec.ext.one', 'sec.ext.other')}
      description={t('sec.ext.desc')}
      info={t('ext.intro')}
      action={
        !adding && datasets.length > 0 ? (
          <button type="button" className="btn btn-small btn-primary" onClick={() => setAdding(true)}>
            <Icon icon={CalendarClock} />
            {t('ext.new')}
          </button>
        ) : undefined
      }
    >
      {error && <StaleNotice error={error} retry={reload} />}
      {action.error && (
        <div className="set-row">
          <ErrorText>{action.error}</ErrorText>
        </div>
      )}
      {data.extracts.length === 0 && !adding && (
        <div className="set-row">
          <p className="muted">{t('ext.none')}</p>
        </div>
      )}
      {data.extracts.length > 0 && (
        <div className="table-wrap">
          <table className="admin-table">
            <caption className="sr-only">{t('ext.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('ext.col.what')}</th>
                <th scope="col">{t('ext.col.how')}</th>
                <th scope="col">{t('ext.col.last')}</th>
                <th scope="col">
                  <span className="sr-only">{t('ext.col.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.extracts.map((e: DatasetExtract) => (
                <Fragment key={e.id}>
                <tr>
                  <td>
                    <div className="stack-tight">
                      <span>
                        <code>{e.dataset}</code> → <code>{e.table}</code>
                      </span>
                      <span className="muted small">{t('ext.by', { who: e.created_by ?? '—' })}</span>
                    </div>
                  </td>
                  <td className="small">
                    {t(e.mode === 'append' ? 'ext.mode.append' : e.mode === 'incremental' ? 'ext.mode.incremental' : 'ext.mode.replace')} · {formatEvery(e.every_minutes)}
                    {e.keep_days ? ` · ${t('ext.keeps', { n: e.keep_days })}` : ''}
                    {e.incremental && (
                      <div className="muted">
                        {e.incremental.watermark
                          ? t('ext.inc.upTo', { column: e.incremental.column, value: e.incremental.watermark })
                          : t('ext.inc.from', { column: e.incremental.column, value: e.incremental.start_from ?? '' })}
                        {e.incremental.keys.length ? ` · ${t('ext.inc.keyed', { keys: e.incremental.keys.join(', ') })}` : ''}
                        {e.incremental.behind && (
                          <>
                            {' '}
                            <span className="tag">{t('ext.inc.behind')}</span>
                          </>
                        )}
                      </div>
                    )}
                    {e.paused ? (
                      <>
                        {' '}
                        <span className="tag">{t('ext.paused')}</span>
                      </>
                    ) : e.next_run_at ? (
                      <div className="muted">{t('ext.next', { when: new Date(e.next_run_at).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) })}</div>
                    ) : null}
                  </td>
                  <td className="small">
                    {(e.recent?.length ?? 0) > 1 && (
                      <span className="run-marks" role="img" aria-label={t('ext.recent', { ok: e.recent!.filter((r) => r.ok).length, n: e.recent!.length })} title={t('ext.recent', { ok: e.recent!.filter((r) => r.ok).length, n: e.recent!.length })}>
                        {e.recent!.map((r, i) => (
                          <i key={i} className={r.ok ? 'is-ok' : 'is-failed'} />
                        ))}
                      </span>
                    )}
                    {e.run_state ? (
                      <span className="tag" role="status">
                        {t(e.run_state === 'running' ? 'ext.running' : 'ext.queued')}
                      </span>
                    ) : e.last_status === null ? (
                      <span className="muted">{t('ext.never')}</span>
                    ) : e.last_status === 'ok' ? (
                      <span>
                        <span className="tag good">{t('ext.ok')}</span> {relativeTime(e.last_run_at!)} ·{' '}
                        {plural(e.last_rows ?? 0, 'ext.rows.one', 'ext.rows.other', { n: (e.last_rows ?? 0).toLocaleString(lang) })}
                      </span>
                    ) : (
                      <div className="stack-tight">
                        <span>
                          <WarnTag>{t('ext.failed')}</WarnTag> {relativeTime(e.last_run_at!)}
                        </span>
                        <span className="muted app-call-error">{e.last_error}</span>
                      </div>
                    )}
                  </td>
                  <td className={e.incremental ? 'actions ext-actions' : 'actions'}>
                    <button type="button" className="btn btn-small" disabled={action.busy || !!e.run_state} onClick={() => act(() => admin.runExtract(team, e.id))}>
                      <Icon icon={RefreshCw} />
                      {t('ext.run')}
                      <span className="sr-only"> {e.table}</span>
                    </button>
                    {e.incremental && (
                      <button
                        type="button"
                        className="btn btn-small btn-ghost"
                        disabled={action.busy}
                        aria-expanded={rereading?.id === e.id}
                        onClick={() => setRereading(rereading?.id === e.id ? null : { id: e.id, from: (e.incremental!.watermark ?? e.incremental!.start_from ?? '').slice(0, e.incremental!.type === 'datetime' ? 19 : undefined) })}
                      >
                        <Icon icon={History} />
                        {t('ext.inc.reread')}
                        <span className="sr-only"> {e.table}</span>
                      </button>
                    )}
                    <button type="button" className="btn btn-small btn-ghost" disabled={action.busy} onClick={() => act(() => admin.updateExtract(team, e.id, { paused: !e.paused }))}>
                      <Icon icon={e.paused ? Play : Pause} />
                      {t(e.paused ? 'ext.resume' : 'ext.pause')}
                      <span className="sr-only"> {e.table}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-small btn-ghost btn-danger-quiet"
                      disabled={action.busy}
                      onClick={async () => {
                        if (!(await confirmAction(t('ext.confirmDelete', { table: e.table }), { danger: true, confirm: t('common.delete') }))) return;
                        act(() => admin.deleteExtract(team, e.id));
                      }}
                    >
                      <Icon icon={Trash2} />
                      {t('common.delete')}
                      <span className="sr-only"> {e.table}</span>
                    </button>
                  </td>
                </tr>
                {rereading?.id === e.id && e.incremental && (
                  <tr className="ext-reread">
                    <td colSpan={4}>
                      <ReadAgain
                        table={e.table}
                        column={e.incremental.column}
                        from={rereading.from}
                        busy={action.busy}
                        onChange={(from) => setRereading({ id: e.id, from })}
                        onCancel={() => setRereading(null)}
                        onGo={() =>
                          act(async () => {
                            await admin.updateExtract(team, e.id, { read_from: rereading.from });
                            setRereading(null);
                            await admin.runExtract(team, e.id);
                          })
                        }
                      />
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && (
        <div className="set-row">
          <div className="set-extra">
            <NewExtract
              team={team}
              datasets={datasets}
              onDone={async () => {
                setAdding(false);
                await reload();
              }}
              onCancel={() => setAdding(false)}
            />
          </div>
        </div>
      )}
    </SettingsSection>
  );
}

function NewExtract(props: { team: string; datasets: string[]; onDone: () => Promise<void>; onCancel: () => void }) {
  const first = props.datasets[0] ?? '';
  const { values: form, patch: setForm, reset } = useForm<{ dataset: string; table: string; mode: ExtractMode; every: number; keep: number }>({
    dataset: first,
    table: `${first}_history`.slice(0, 63),
    mode: 'append',
    every: 15,
    keep: 30,
  });
  const [inc, setInc] = useState<IncrementalChoice>({ column: '', param: '', start_from: '', keys: [], overlap_minutes: 0 });
  const suffix = (mode: ExtractMode) => (mode === 'append' ? 'history' : 'copy');
  const action = useAction();
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          const made = await admin.createExtract(props.team, {
            dataset: form.dataset,
            table: form.table,
            mode: form.mode,
            every_minutes: form.every,
            ...(form.mode === 'append' ? { keep_days: form.keep } : {}),
            ...(form.mode === 'incremental' ? { incremental: inc } : {}),
          });
          reset(form);
          // Its first run at once, to see that it works: it goes on in the background and the list shows it.
          await admin.runExtract(props.team, made.extract.id);
          await props.onDone();
        });
      }}
    >
      <h3>{t('ext.new')}</h3>
      <div className="row">
        <label className="field">
          <span>{t('ext.dataset')}</span>
          <select
            value={form.dataset}
            onChange={(e) => setForm({ ...form, dataset: e.target.value, table: `${e.target.value}_${suffix(form.mode)}`.slice(0, 63) })}
          >
            {props.datasets.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label className="field grow">
          <span>{t('ext.table')}</span>
          <input required pattern="[a-z][a-z0-9_]{0,62}" value={form.table} onChange={(e) => setForm({ ...form, table: e.target.value })} />
        </label>
      </div>
      <fieldset className="field">
        <legend>{t('ext.mode')}</legend>
        {(['append', 'replace', 'incremental'] as const).map((m) => (
          <label key={m} className="check">
            <input
              type="radio"
              name="extract-mode"
              checked={form.mode === m}
              onChange={() => setForm({ ...form, mode: m, table: form.table === `${form.dataset}_${suffix(form.mode)}`.slice(0, 63) ? `${form.dataset}_${suffix(m)}`.slice(0, 63) : form.table })}
            />
            <span>
              <strong>{t(m === 'append' ? 'ext.mode.append' : m === 'incremental' ? 'ext.mode.incremental' : 'ext.mode.replace')}</strong>
              <span className="muted small"> — {t(m === 'append' ? 'ext.mode.appendHint' : m === 'incremental' ? 'ext.mode.incrementalHint' : 'ext.mode.replaceHint')}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {form.mode === 'incremental' && form.dataset && <IncrementalFields team={props.team} dataset={form.dataset} value={inc} onChange={setInc} />}
      <div className="row">
        <label className="field">
          <span>{t('ext.every')}</span>
          <select value={form.every} onChange={(e) => setForm({ ...form, every: Number(e.target.value) })}>
            {EXTRACT_EVERY.map((m) => (
              <option key={m} value={m}>
                {formatEvery(m)}
              </option>
            ))}
          </select>
        </label>
        {form.mode === 'append' && (
          <label className="field">
            <span>{t('ext.keep')}</span>
            <select value={form.keep} onChange={(e) => setForm({ ...form, keep: Number(e.target.value) })}>
              {EXTRACT_KEEP.map((d) => (
                <option key={d} value={d}>
                  {t('ext.days', { n: d })}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <p className="muted small">{t('ext.asYou')}</p>
      <ErrorText>{action.error}</ErrorText>
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={action.busy || !form.dataset || (form.mode === 'incremental' && (!inc.param || !inc.column || !inc.start_from))}>
          {action.busy ? t('ext.running') : t('ext.create')}
        </button>
        <button type="button" className="btn btn-ghost" onClick={props.onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** How an incremental extract reads: the column of its watermark, the parameter that receives it, keys and where it starts. */
interface IncrementalChoice {
  column: string;
  param: string;
  start_from: string;
  keys: string[];
  overlap_minutes: number;
}

/** A parameter type that can carry a watermark. */
const WATERMARK_TYPES = new Set(['date', 'datetime', 'int']);

/** The choices of an incremental extract, from the dataset's parameters and columns. */
function IncrementalFields(props: { team: string; dataset: string; value: IncrementalChoice; onChange: (v: IncrementalChoice) => void }) {
  const id = useId();
  const { data, error } = useLoad(() => admin.dataset(props.team, props.dataset), [props.team, props.dataset]);
  const { value, onChange } = props;
  const params = (data?.parameters ?? []).filter((p) => WATERMARK_TYPES.has(p.type));
  const columns = data?.columns ?? [];
  // Choose for the person what the dataset makes plain: its only such parameter, a column of the same type.
  useEffect(() => {
    if (!data) return;
    const param = params.find((p) => p.name === value.param) ?? (params.length === 1 ? params[0] : undefined);
    const fits = (c: { type: string }) => (param?.type === 'int' ? /INT/i.test(c.type) : /DATE|TIME/i.test(c.type));
    const column = columns.some((c) => c.name === value.column) ? value.column : (columns.find(fits)?.name ?? '');
    const keys = value.keys.filter((k) => columns.some((c) => c.name === k));
    if (param?.name !== value.param || column !== value.column || keys.length !== value.keys.length) onChange({ ...value, param: param?.name ?? '', column, keys });
    // Only when the dataset's details arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  if (error) return <ErrorText>{error}</ErrorText>;
  if (!data) return <p className="muted small">{t('app.loading')}</p>;
  if (!params.length) return <p className="muted small ext-inc-none">{t('ext.inc.noParam', { dataset: props.dataset })}</p>;
  const type = params.find((p) => p.name === value.param)?.type;
  const keyed = value.keys.length > 0;
  return (
    <div className="stack-tight ext-inc">
      <div className="row">
        <label className="field">
          <span>{t('ext.inc.column')}</span>
          <select required value={value.column} onChange={(e) => onChange({ ...value, column: e.target.value })}>
            <option value="" disabled>
              {t('ext.inc.choose')}
            </option>
            {columns.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('ext.inc.param')}</span>
          <select required value={value.param} onChange={(e) => onChange({ ...value, param: e.target.value })}>
            <option value="" disabled>
              {t('ext.inc.choose')}
            </option>
            {params.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name} ({p.type})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('ext.inc.start')}</span>
          <input
            required
            value={value.start_from}
            placeholder={type === 'date' ? '2026-01-01' : type === 'int' ? '0' : '2026-01-01 00:00:00'}
            onChange={(e) => onChange({ ...value, start_from: e.target.value })}
          />
        </label>
      </div>
      <fieldset className="field">
        <legend>{t('ext.inc.keys')}</legend>
        <div className="row ext-inc-keys" role="group" aria-describedby={`${id}-keys`}>
          {columns.map((c) => (
            <label key={c.name} className="check">
              <input
                type="checkbox"
                checked={value.keys.includes(c.name)}
                onChange={(e) =>
                  onChange({
                    ...value,
                    keys: e.target.checked ? [...value.keys, c.name] : value.keys.filter((k) => k !== c.name),
                    overlap_minutes: e.target.checked || value.keys.length > 1 ? value.overlap_minutes : 0,
                  })
                }
              />
              <span>{c.name}</span>
            </label>
          ))}
        </div>
        <span id={`${id}-keys`} className="muted small">
          {t('ext.inc.keysHint')}
        </span>
      </fieldset>
      {keyed && type !== 'int' && (
        <div className="row">
          <label className="field">
            <span>{t('ext.inc.overlap')}</span>
            <select value={value.overlap_minutes} onChange={(e) => onChange({ ...value, overlap_minutes: Number(e.target.value) })}>
              {EXTRACT_OVERLAP.map((m) => (
                <option key={m} value={m}>
                  {m === 0 ? t('ext.inc.overlap.none') : formatOverlap(m)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <p className="muted small">{t('ext.inc.hint', { example: exampleWhere(value.column || 'updated_at', value.param || 'since', type) })}</p>
    </div>
  );
}

/** The filter a dataset writes for an incremental extract, with its column and parameter. */
function exampleWhere(column: string, param: string, type: string | undefined): string {
  const placeholder = type === 'date' ? 'Date' : type === 'int' ? 'Int64' : 'DateTime';
  return `WHERE ${column} >= {${param}:${placeholder}} ORDER BY ${column}`;
}

/** How far before the watermark, in words. */
function formatOverlap(minutes: number): string {
  if (minutes < 1440) return plural(minutes / 60, 'ext.inc.overlap.hours.one', 'ext.inc.overlap.hours.other');
  return plural(minutes / 1440, 'ext.inc.overlap.days.one', 'ext.inc.overlap.days.other');
}

/** Reading an incremental extract again from a value: the rows from it leave the table and its next run reads them again. */
function ReadAgain(props: { table: string; column: string; from: string; busy: boolean; onChange: (from: string) => void; onCancel: () => void; onGo: () => void }) {
  const id = useId();
  return (
    <form
      className="stack-tight"
      onSubmit={(e) => {
        e.preventDefault();
        props.onGo();
      }}
    >
      <div className="row files-pick">
        <label className="field" htmlFor={`${id}-from`}>
          <span>{t('ext.inc.rereadFrom', { column: props.column })}</span>
          <input id={`${id}-from`} required value={props.from} onChange={(e) => props.onChange(e.target.value)} />
        </label>
        <button type="submit" className="btn btn-small" disabled={props.busy || !props.from.trim()}>
          {t('ext.inc.rereadGo')}
        </button>
        <button type="button" className="btn btn-small btn-ghost" onClick={props.onCancel}>
          {t('common.cancel')}
        </button>
      </div>
      <p className="muted small">{t('ext.inc.rereadHint', { table: props.table })}</p>
    </form>
  );
}
