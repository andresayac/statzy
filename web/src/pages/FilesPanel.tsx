import { useId, useRef, useState, type FormEvent } from 'react';
import { files as filesApi, FILE_REFRESH_EVERY, type FileSourceView, type FilesState, type ImportedTable, type ImportResult } from '../api';
import { currentLanguage, plural, relativeTime, t, translateError } from '../i18n';
import { Link } from '../router';
import { Link2, RefreshCw, Trash2 } from 'lucide-react';
import { confirmAction, ErrorText, FilePicker, formatDate, formatEvery, Icon, Notice, useAction, useLoad, LoadFailed, StaleNotice, WarnTag } from '../ui';

const ACCEPT = '.csv,.tsv,.txt,.xlsx,.json';

/** A table name from a file name, the way the platform would name it. */
export function tableNameFor(fileName: string): string {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  if (!base) return 'imported_file';
  return /^[a-z]/.test(base) ? base : `t_${base}`;
}

/** Last parts of addresses that say nothing about the file (a published sheet's ends in "pub"). */
const GENERIC_PARTS = new Set(['pub', 'export', 'download', 'file', 'raw', 'view', 'edit', 'uc', 'content', 'data']);

/** A table name from a file's address: its last part, unless that says nothing about it. Empty while it is no address. */
export function tableNameForAddress(address: string): string {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return '';
  }
  let last = url.pathname.split('/').filter(Boolean).pop() ?? '';
  try {
    last = decodeURIComponent(last);
  } catch {
    // Kept as written.
  }
  const base = last.replace(/\.[^.]+$/, '');
  if (!base || GENERIC_PARTS.has(base.toLowerCase()) || base.length > 40) return 'imported_sheet';
  return tableNameFor(last);
}

const number = (n: number) => new Intl.NumberFormat(currentLanguage()).format(n);

/**
 * The team's imported files: each one is a table its datasets and dashboards
 * read. Editors and leads import a CSV, Excel or JSON file, replace or delete
 * it, or load the sample data; viewers see the list.
 */
export function FilesPanel(props: {
  /** Without the list of tables, for a step that only imports. */
  compact?: boolean;
  /** Offer the sample data too. */
  sample?: boolean;
  onImported?: (table: ImportedTable & { connection: string }) => void | Promise<void>;
  onSample?: (result: { dashboard: string; created: boolean }) => void | Promise<void>;
}) {
  const { data, error, reload } = useLoad(() => filesApi.list(), []);
  if (!data) return error ? <LoadFailed error={error} retry={reload} /> : <p className="muted">{t('app.loading')}</p>;
  if (!data.available) return <p className="muted">{t('files.unavailable')}</p>;
  return (
    <div className="stack">
      {error && <StaleNotice error={error} retry={reload} />}
      {data.can_import && <ImportForm state={data} reload={reload} onImported={props.onImported} />}
      {data.can_import && props.sample && <SampleData reload={reload} onSample={props.onSample} loaded={data.tables.some((x) => x.name === 'sample_orders')} />}
      {!data.can_import && <p className="muted small">{t('files.viewer')}</p>}
      {!props.compact && <TableList state={data} reload={reload} />}
    </div>
  );
}

type ImportedHandler = ((table: ImportedTable & { connection: string }) => void | Promise<void>) | undefined;

/** Import from a file on this computer, or from an address read again every so often. */
function ImportForm({ state, reload, onImported }: { state: FilesState; reload: () => Promise<void>; onImported?: ImportedHandler }) {
  const [from, setFrom] = useState<'file' | 'address'>('file');
  const [done, setDone] = useState<(ImportResult) | null>(null);
  const imported = async (saved: ImportResult) => {
    setDone(saved);
    await reload();
    await onImported?.(saved);
  };
  return (
    <div className="stack-tight files-import">
      <div className="seg" role="radiogroup" aria-label={t('files.from')}>
        {(['file', 'address'] as const).map((f) => (
          <button
            key={f}
            type="button"
            role="radio"
            aria-checked={from === f}
            onClick={() => {
              setFrom(f);
              setDone(null);
            }}
          >
            {f === 'address' && <Icon icon={Link2} />}
            {t(f === 'file' ? 'files.from.file' : 'files.from.address')}
          </button>
        ))}
      </div>
      {from === 'file' ? (
        <FileImport state={state} onImported={imported} onPick={() => setDone(null)} />
      ) : (
        <AddressImport state={state} onImported={imported} onStart={() => setDone(null)} />
      )}
      {done && <ImportDone done={done} />}
    </div>
  );
}

function FileImport({ state, onImported, onPick }: { state: FilesState; onImported: (saved: ImportResult) => Promise<void>; onPick: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [table, setTable] = useState('');
  const [replace, setReplace] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const action = useAction();
  const exists = state.tables.some((x) => x.name === table);
  const tooLarge = file ? file.size > state.limits.bytes : false;

  const pick = (f: File | null) => {
    setFile(f);
    onPick();
    action.setError('');
    if (f) {
      setTable(tableNameFor(f.name));
      setReplace(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    void action.run(async () => {
      const saved = await filesApi.upload(file, table.trim(), exists && replace);
      setFile(null);
      setTable('');
      setReplace(false);
      if (input.current) input.current.value = '';
      await onImported(saved);
    });
  };

  return (
    <form className="stack-tight" onSubmit={submit}>
      <p className="muted small">{t('files.intro', { mb: Math.round(state.limits.bytes / 1024 / 1024), rows: number(state.limits.rows) })}</p>
      <div className="row files-pick">
        <FilePicker label={t('files.file')} accept={ACCEPT} file={file} onPick={pick} inputRef={input} />
        {file && (
          <label className="field">
            <span>{t('files.table')}</span>
            <input value={table} onChange={(e) => setTable(e.target.value.toLowerCase())} pattern="[a-z][a-z0-9_]{0,62}" maxLength={63} required />
          </label>
        )}
      </div>
      {file && exists && <ReplaceCheck table={table} replace={replace} setReplace={setReplace} fromAddress={Boolean(state.tables.find((x) => x.name === table)?.source)} />}
      {tooLarge && <ErrorText>{t('files.tooLarge', { mb: Math.round(state.limits.bytes / 1024 / 1024) })}</ErrorText>}
      <ErrorText>{action.error}</ErrorText>
      {file && (
        <div className="row">
          <button type="submit" className="btn btn-primary btn-small" disabled={action.busy || tooLarge || !table.trim() || (exists && !replace)}>
            {action.busy ? t('files.importing') : exists && replace ? t('files.replaceGo') : t('files.import')}
          </button>
        </div>
      )}
    </form>
  );
}

function AddressImport({ state, onImported, onStart }: { state: FilesState; onImported: (saved: ImportResult) => Promise<void>; onStart: () => void }) {
  const id = useId();
  const [url, setUrl] = useState('');
  const [table, setTable] = useState('');
  // The table is named after the address until the person names it.
  const [named, setNamed] = useState(false);
  const [every, setEvery] = useState<number>(FILE_REFRESH_EVERY[0]);
  const [replace, setReplace] = useState(false);
  const action = useAction();
  const exists = state.tables.some((x) => x.name === table);
  const https = /^https:\/\/\S+$/i.test(url.trim());

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // What the last import said goes: this one speaks for itself.
    onStart();
    void action.run(async () => {
      const saved = await filesApi.fromAddress({ url: url.trim(), table: table.trim(), replace: exists && replace, every_minutes: every });
      setUrl('');
      setTable('');
      setNamed(false);
      setReplace(false);
      await onImported(saved);
    });
  };

  return (
    <form className="stack-tight" onSubmit={submit}>
      <p className="muted small">{t('files.address.intro', { mb: Math.round(state.limits.bytes / 1024 / 1024), rows: number(state.limits.rows) })}</p>
      <label className="field" htmlFor={`${id}-url`}>
        <span>{t('files.address')}</span>
        <input
          id={`${id}-url`}
          type="url"
          inputMode="url"
          value={url}
          placeholder="https://"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setUrl(e.target.value);
            action.setError('');
            if (!named) setTable(tableNameForAddress(e.target.value));
          }}
          required
        />
      </label>
      {url.trim() && !https && <p className="muted small">{t('files.address.https')}</p>}
      <div className="row files-pick">
        <label className="field">
          <span>{t('files.table')}</span>
          <input
            value={table}
            onChange={(e) => {
              setTable(e.target.value.toLowerCase());
              setNamed(true);
            }}
            pattern="[a-z][a-z0-9_]{0,62}"
            maxLength={63}
            required
          />
        </label>
        <label className="field">
          <span>{t('files.address.every')}</span>
          <select value={every} onChange={(e) => setEvery(Number(e.target.value))}>
            {FILE_REFRESH_EVERY.map((m) => (
              <option key={m} value={m}>
                {formatEvery(m)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {exists && <ReplaceCheck table={table} replace={replace} setReplace={setReplace} fromAddress={false} />}
      <p className="muted small">{t('files.address.public')}</p>
      <details className="files-how">
        <summary className="small">{t('files.address.how')}</summary>
        <p className="muted small">{t('files.address.howSheets')}</p>
        <p className="muted small">{t('files.address.howOther')}</p>
      </details>
      <ErrorText>{action.error}</ErrorText>
      <div className="row">
        <button type="submit" className="btn btn-primary btn-small" disabled={action.busy || !https || !table.trim() || (exists && !replace)}>
          {action.busy ? t('files.reading') : exists && replace ? t('files.replaceGo') : t('files.import')}
        </button>
      </div>
    </form>
  );
}

/** Replacing a table of that name; one read from an address stops being read from there when a file replaces it. */
function ReplaceCheck(props: { table: string; replace: boolean; setReplace: (v: boolean) => void; fromAddress: boolean }) {
  return (
    <div className="stack-tight">
      <label className="check">
        <input type="checkbox" checked={props.replace} onChange={(e) => props.setReplace(e.target.checked)} />
        <span>{t('files.replace', { name: props.table })}</span>
      </label>
      {props.fromAddress && props.replace && <p className="muted small">{t('files.replaceStops')}</p>}
    </div>
  );
}

/** What an import did, and what the reading of the file had to say. */
function ImportDone({ done }: { done: ImportResult }) {
  return (
    <>
      <Notice tone="good">
        <p>
          {t('files.imported', {
            name: done.name,
            rows: plural(done.rows, 'count.rows.one', 'count.rows.other', { n: number(done.rows) }),
            columns: plural(done.columns.length, 'count.columns.one', 'count.columns.other'),
          })}
        </p>
        {done.source && <p>{t('files.address.done', { every: formatEvery(done.source.every_minutes) })}</p>}
        {done.formulas_calculated ? <p>{plural(done.formulas_calculated, 'files.calculated.one', 'files.calculated.other', { n: number(done.formulas_calculated) })}</p> : null}
      </Notice>
      {done.warnings?.length ? (
        <Notice tone="warn">
          <p>{t('files.warnings')}</p>
          <ul>
            {done.warnings.map((w) => (
              <li key={w.column}>{translateError(w.message, w.code, w.params)}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {done.formulas_without_result ? (
        <Notice tone="warn">
          <p>{plural(done.formulas_without_result, 'files.uncalculated.one', 'files.uncalculated.other', { n: number(done.formulas_without_result) })}</p>
        </Notice>
      ) : null}
    </>
  );
}

function SampleData({
  reload,
  onSample,
  loaded,
}: {
  reload: () => Promise<void>;
  onSample?: ((result: { dashboard: string; created: boolean }) => void | Promise<void>) | undefined;
  /** The sample's tables are already there (loaded before, in this visit or another). */
  loaded: boolean;
}) {
  const action = useAction();
  const [done, setDone] = useState<string | null>(null);
  return (
    <div className="stack-tight files-sample">
      <div className="row spread">
        <span className="stack-tight">
          <strong>{t('files.sample.title')}</strong>
          <span className="muted small">{t('files.sample.hint')}</span>
        </span>
        <button
          type="button"
          className="btn btn-small"
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              const r = await filesApi.sample();
              setDone(r.dashboard);
              await reload();
              await onSample?.(r);
            })
          }
        >
          {action.busy ? t('files.importing') : done || loaded ? t('files.sample.again') : t('files.sample.go')}
        </button>
      </div>
      <ErrorText>{action.error}</ErrorText>
      {done && (
        <Notice tone="good">
          <p>
            {t('files.sample.done')} <Link href={`/d/${encodeURIComponent(done)}`}>{t('files.sample.open')}</Link>
          </p>
        </Notice>
      )}
    </div>
  );
}

function TableList({ state, reload }: { state: FilesState; reload: () => Promise<void> }) {
  const action = useAction();
  const act = (fn: () => Promise<unknown>) =>
    void action.run(async () => {
      try {
        await fn();
      } finally {
        // A refresh that failed is kept on its table: the list shows it either way.
        await reload();
      }
    });
  if (!state.tables.length) return <p className="muted files-list">{t('files.empty')}</p>;
  return (
    <div className="stack-tight files-list">
      <ErrorText>{action.error}</ErrorText>
      <div className="table-wrap">
        <table className="admin-table files-table">
          <thead>
            <tr>
              <th>{t('files.col.table')}</th>
              <th className="files-col-file">{t('files.col.file')}</th>
              <th>{t('files.col.rows')}</th>
              <th>{t('files.col.imported')}</th>
              {state.can_import && (
                <th>
                  <span className="sr-only">{t('common.actions')}</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {state.tables.map((x) => (
              <tr key={x.name}>
                <td>
                  <strong>{x.name}</strong>
                  <div className="muted small" title={x.columns.map((c) => `${c.name} ${c.type}`).join('\n')}>
                    {t('files.columns', {
                      columns: plural(x.columns.length, 'count.columns.one', 'count.columns.other'),
                      names: x.columns.slice(0, 4).map((c) => c.name).join(', ') + (x.columns.length > 4 ? '…' : ''),
                    })}
                  </div>
                  {x.source && <SourceLine table={x.name} source={x.source} canChange={state.can_import} busy={action.busy} act={act} />}
                </td>
                <td className="files-col-file">{x.file_name}</td>
                <td>{number(x.rows)}</td>
                <td className="small">
                  {formatDate(x.imported_at)}
                  {x.imported_by && <div className="muted files-by">{x.imported_by}</div>}
                  {x.source?.status === 'failed' && (
                    <div className="stack-tight files-failed">
                      <span>
                        <WarnTag>{t('files.source.failed')}</WarnTag> {x.source.last_refresh_at ? relativeTime(x.source.last_refresh_at) : ''}
                      </span>
                      <span className="muted">{translateError(x.source.error ?? '', x.source.error_code ?? undefined, x.source.error_params ?? undefined)}</span>
                    </div>
                  )}
                </td>
                {state.can_import && (
                  <td className="actions">
                    {x.source && (
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={action.busy}
                        aria-label={t('files.source.refreshTable', { name: x.name })}
                        onClick={() => act(() => filesApi.refresh(x.name))}
                      >
                        <Icon icon={RefreshCw} />
                        {t('files.source.refresh')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-small btn-ghost btn-danger-quiet"
                      disabled={action.busy}
                      aria-label={t('files.deleteTable', { name: x.name })}
                      onClick={() => {
                        void action.confirmRun(t('files.confirmDelete', { name: x.name }), { danger: true, confirm: t('common.delete') }, async () => {
                          await filesApi.remove(x.name);
                          await reload();
                        });
                      }}
                    >
                      <Icon icon={Trash2} />
                      {t('common.delete')}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {state.connection && <p className="muted small">{t('files.connection', { name: state.connection })}</p>}
    </div>
  );
}

/** Where a table is read from, how often, and (for editors and leads) a choice to change it, pause it or stop it. */
function SourceLine(props: { table: string; source: FileSourceView; canChange: boolean; busy: boolean; act: (fn: () => Promise<unknown>) => void }) {
  const { source } = props;
  const value = source.paused ? 'paused' : String(source.every_minutes);
  const label = t('files.source.every', { name: props.table });
  return (
    <div className="muted small files-source">
      <span className="files-source-from">
        <Icon icon={Link2} />
        {t('files.source.from', { host: source.host })}
      </span>
      {props.canChange ? (
        <select
          aria-label={label}
          value={value}
          disabled={props.busy}
          onChange={async (e) => {
            const v = e.target.value;
            if (v === 'stop') {
              e.target.value = value;
              if (!(await confirmAction(t('files.source.confirmStop', { name: props.table, host: source.host }), { confirm: t('files.source.stop') }))) return;
              props.act(() => filesApi.stopSource(props.table));
            } else if (v === 'paused') props.act(() => filesApi.setSource(props.table, { paused: true }));
            else props.act(() => filesApi.setSource(props.table, { every_minutes: Number(v), paused: false }));
          }}
        >
          {everyChoices(source).map((m) => (
            <option key={m} value={m}>
              {formatEvery(m)}
            </option>
          ))}
          <option value="paused">{t('files.source.paused')}</option>
          <option value="stop">{t('files.source.stop')}</option>
        </select>
      ) : (
        <span>· {source.paused ? t('files.source.paused') : formatEvery(source.every_minutes)}</span>
      )}
    </div>
  );
}

/** The choices of how often, with the source's own if the installation no longer offers it. */
function everyChoices(source: FileSourceView): number[] {
  return [...new Set([...FILE_REFRESH_EVERY, source.every_minutes])].sort((a, b) => a - b);
}

/** The team's imported files, as a page of their own. */
export function FilesPage() {
  return (
    <section className="page wide">
      <div className="page-head">
        <div>
          <h1>{t('files.title')}</h1>
          <p className="muted">{t('files.subtitle')}</p>
        </div>
      </div>
      <div className="panel">
        <FilesPanel sample />
      </div>
    </section>
  );
}
