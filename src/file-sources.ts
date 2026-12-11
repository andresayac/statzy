import { randomUUID } from 'node:crypto';
import { log } from './log.js';
import { principalFor, type Principal } from './auth.js';
import type { FileStore } from './connectors/files.js';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import { readTableApart } from './file-reader.js';
import { MAX_IMPORT_BYTES } from './file-reading.js';
import { columnNames, importTable, type ImportWarning } from './imports.js';
import { enqueue, runNextJob, type JobHandler } from './jobs.js';
import { metrics } from './metrics.js';
import { notify } from './notifications.js';
import { outboundFetch } from './outbound.js';
import { FILE_REFRESH_EVERY } from './shared/limits.js';
import type { FileSourceView, ImportedTable } from './shared/api/admin.js';
export type { FileSourceView } from './shared/api/admin.js';
import type { Services } from './workspace.js';

/**
 * Tables imported from an address (FEAT-20): a CSV, JSON or Excel file at an
 * https address, such as a spreadsheet published as CSV, read when it is set
 * and again on a schedule. Each refresh replaces the table, read the same way
 * as an upload; it stops with an error, keeping the table as it was, when a
 * column the table had is gone from the file, since the datasets that read it
 * would break.
 *
 * The server fetches an address a lead or an editor typed: the outbound
 * checks apply (src/outbound.ts: never a metadata service; private networks
 * only when the installation allows them), at most 25 MB within a minute. The
 * address is sealed, since one can hold a key, and never comes back to the
 * web app: it shows the host.
 */

export { FILE_REFRESH_EVERY } from './shared/limits.js';

/** How long the address has to answer and send the whole file. */
export const FETCH_LIMIT_MS = 60_000;
/** A refresh on its schedule is stopped after this long: the fetch, reading the file in its worker, and writing it. */
export const REFRESH_LIMIT_MS = 5 * 60_000;
/** Addresses longer than this are refused. */
const MAX_URL = 2_000;

export type FileServices = Services & { files: FileStore };

/** An address people may import from: https, with no user name or password before the host. */
export function sourceAddress(value: unknown): URL {
  const text = typeof value === 'string' ? value.trim() : '';
  let url: URL | null;
  try {
    url = text && text.length <= MAX_URL ? new URL(text) : null;
  } catch {
    url = null;
  }
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    throw new UserError('Give the address of the file, starting with https://.', 'invalid', 'file_source.bad_url');
  }
  url.hash = '';
  return url;
}

function every(value: unknown): number {
  if (!(FILE_REFRESH_EVERY as readonly unknown[]).includes(value)) {
    throw new UserError(`Read it again every ${FILE_REFRESH_EVERY.join(', ')} minutes.`, 'invalid', 'file_source.bad_every', { p1: FILE_REFRESH_EVERY.join(', ') });
  }
  return value as number;
}

/** The file's name as the answer gives it (Content-Disposition), else the address's last part, else its host. */
function nameOf(res: Response, url: URL): string {
  const disposition = res.headers.get('content-disposition') ?? '';
  let name: string;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)?''([^;]+)/.exec(disposition);
  const plain = /filename\s*=\s*"?([^";]+)"?/.exec(disposition);
  try {
    name = star ? decodeURIComponent(star[1]!.trim()) : (plain?.[1]?.trim() ?? '');
  } catch {
    name = plain?.[1]?.trim() ?? '';
  }
  if (!name) {
    const last = url.pathname.split('/').filter(Boolean).pop() ?? '';
    try {
      name = decodeURIComponent(last);
    } catch {
      name = last;
    }
  }
  return (
    name
      .split(/[\\/]/)
      .pop()!
      .replace(/[\u0000-\u001f]/g, '')
      .trim()
      .slice(0, 200) || url.hostname
  );
}

const tooLarge = () => new UserError('The file is too large (at most 25 MB).', 'invalid', 'file.too_large', { max: '25 MB' });

/**
 * The file at an address: its name and bytes. Errors say what the address
 * answered (a page that asks to sign in, a missing file, one too large) in
 * words a person can act on. `signal` stops it.
 */
export async function fetchSource(url: URL, signal?: AbortSignal): Promise<{ fileName: string; bytes: Uint8Array }> {
  const timeout = AbortSignal.timeout(FETCH_LIMIT_MS);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const unreachable = () => new UserError(`Could not read the file at ${url.host}.`, 'invalid', 'file_source.unreachable', { p1: url.host });
  const timedOut = () =>
    new UserError(`${url.host} did not send the file within ${FETCH_LIMIT_MS / 1000} seconds.`, 'invalid', 'file_source.timeout', { p1: url.host, p2: FETCH_LIMIT_MS / 1000 });
  const failed = (err: unknown) => {
    if (signal?.aborted) return signal.reason instanceof Error ? signal.reason : new Error('Stopped.');
    if (err instanceof UserError) return err;
    if (timeout.aborted) return timedOut();
    return unreachable();
  };
  let res: Response;
  try {
    res = await outboundFetch(url, {
      signal: stop,
      headers: {
        accept: 'text/csv, application/json, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, text/plain;q=0.9, */*;q=0.5',
        'user-agent': 'Statzy (file import)',
      },
    });
  } catch (err) {
    throw failed(err);
  }
  const cancel = () => res.body?.cancel().catch(() => undefined);
  if (res.status === 401 || res.status === 403) {
    await cancel();
    throw new UserError(
      `${url.host} asks for permission to read the file (${res.status}): publish it so that anyone with the address can read it.`,
      'invalid',
      'file_source.denied',
      { p1: url.host, p2: res.status },
    );
  }
  if (!res.ok) {
    await cancel();
    throw new UserError(`${url.host} answered ${res.status} instead of the file.`, 'invalid', 'file_source.status', { p1: url.host, p2: res.status });
  }
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  const webPage = () =>
    new UserError(
      `The address gives a web page, not a file: ${url.host} may ask to sign in. For a spreadsheet, publish it as CSV and use the address that gives.`,
      'invalid',
      'file_source.web_page',
      { p1: url.host },
    );
  if (type.startsWith('text/html') || type.startsWith('application/xhtml')) {
    await cancel();
    throw webPage();
  }
  if (Number(res.headers.get('content-length') ?? 0) > MAX_IMPORT_BYTES) {
    await cancel();
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const reader = res.body?.getReader();
    for (;;) {
      if (!reader) break;
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_IMPORT_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
  } catch (err) {
    throw failed(err);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  // A page served as something else (a sign-in page with no type) is not a file either.
  if (/^\s*<(!doctype html|html)[\s>]/i.test(new TextDecoder('utf-8').decode(bytes.subarray(0, 256)).replace(/^﻿/, ''))) throw webPage();
  return { fileName: nameOf(res, url), bytes };
}

interface SourceRow {
  team_id: string;
  name: string;
  columns: { name: string; type: string }[];
  source_id: string;
  source_url: string;
  source_host: string;
  source_by: string | null;
  refresh_minutes: number;
  next_refresh_at: string | Date | null;
  refresh_status: 'ok' | 'failed' | null;
}

const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

/** The sources of a team's tables, by table name. */
export async function fileSources(db: Db, teamId: string): Promise<Map<string, FileSourceView>> {
  const rows = await db.query<{
    name: string;
    source_host: string;
    refresh_minutes: number;
    next_refresh_at: string | Date | null;
    last_refresh_at: string | Date | null;
    refresh_status: 'ok' | 'failed' | null;
    refresh_error: string | null;
    refresh_error_code: string | null;
    refresh_error_params: Record<string, string | number> | null;
    set_by: string | null;
  }>(
    `SELECT f.name, f.source_host, f.refresh_minutes, f.next_refresh_at, f.last_refresh_at, f.refresh_status, f.refresh_error,
            f.refresh_error_code, f.refresh_error_params, u.name AS set_by
       FROM file_tables f LEFT JOIN users u ON u.id = f.source_by
      WHERE f.team_id = $1 AND f.source_url IS NOT NULL`,
    [teamId],
  );
  return new Map(
    rows.map((r) => [
      r.name,
      {
        host: r.source_host,
        every_minutes: r.refresh_minutes,
        paused: r.next_refresh_at === null,
        next_refresh_at: iso(r.next_refresh_at),
        last_refresh_at: iso(r.last_refresh_at),
        status: r.refresh_status,
        error: r.refresh_error,
        error_code: r.refresh_error_code,
        error_params: r.refresh_error_params,
        set_by: r.set_by,
      },
    ]),
  );
}

/** Whether a team's table is read from an address. */
export async function hasSource(db: Db, teamId: string, table: string): Promise<boolean> {
  return (await db.query('SELECT 1 FROM file_tables WHERE team_id = $1 AND name = $2 AND source_url IS NOT NULL', [teamId, table])).length > 0;
}

/** The table no longer comes from an address (a file replaced it, or someone stopped it): it stays as it is. */
export async function clearSource(db: Db, teamId: string, table: string): Promise<void> {
  await db.query(
    `UPDATE file_tables SET source_id = NULL, source_url = NULL, source_host = NULL, source_by = NULL, refresh_minutes = NULL, next_refresh_at = NULL,
            last_refresh_at = NULL, refresh_status = NULL, refresh_error = NULL, refresh_error_code = NULL, refresh_error_params = NULL
      WHERE team_id = $1 AND name = $2`,
    [teamId, table],
  );
}

/** How a refresh went: the source as it is now (null when it was stopped meanwhile), the table it wrote, and its error. */
export interface Refreshed {
  source: FileSourceView | null;
  imported: Imported | null;
  error: UserError | null;
}

type Imported = ImportedTable & { connection: string; warnings: ImportWarning[]; formulas_calculated: number; formulas_without_result: number };

/**
 * Imports the file at an address as a table, and reads it again every so
 * often. Tried once now: a failure saves nothing. `replace` replaces a table
 * of that name, as an upload does.
 */
export async function importFromAddress(
  services: FileServices,
  who: Principal,
  input: { url: unknown; table: string; replace: boolean; every_minutes: unknown },
  signal?: AbortSignal,
): Promise<Imported & { source: FileSourceView }> {
  if (who.role === 'viewer') throw new UserError('Viewers cannot import files. Ask an editor or a team lead.', 'forbidden', 'import.viewer');
  const url = sourceAddress(input.url);
  const minutes = every(input.every_minutes);
  const fetched = await fetchSource(url, signal);
  const read = await readTableApart(fetched.fileName, fetched.bytes, signal);
  const saved = await importTable(services.db, services.files, services.pool, who, { table: input.table, fileName: fetched.fileName, ...read, replace: input.replace });
  await services.db.query(
    `UPDATE file_tables SET source_id = $3, source_url = $4, source_host = $5, source_by = $6, refresh_minutes = $7,
            next_refresh_at = now() + make_interval(mins => $7), last_refresh_at = now(), refresh_status = 'ok',
            refresh_error = NULL, refresh_error_code = NULL, refresh_error_params = NULL
      WHERE team_id = $1 AND name = $2`,
    [who.teamId, saved.name, randomUUID(), services.pool.box.seal(url.href), url.host, who.userId, minutes],
  );
  return { ...saved, source: (await fileSources(services.db, who.teamId)).get(saved.name)! };
}

/** How often a table is read from its address, and whether it is paused. Taking it back from a pause reads it at its next check. */
export async function updateSource(db: Db, teamId: string, table: string, input: { every_minutes?: unknown; paused?: unknown }): Promise<FileSourceView> {
  const [row] = await db.query<{ refresh_minutes: number; next_refresh_at: string | Date | null }>(
    'SELECT refresh_minutes, next_refresh_at FROM file_tables WHERE team_id = $1 AND name = $2 AND source_url IS NOT NULL',
    [teamId, table],
  );
  if (!row) throw new UserError(`"${table}" is not read from an address.`, 'not_found', 'file_source.none', { p1: table });
  const minutes = input.every_minutes === undefined ? row.refresh_minutes : every(input.every_minutes);
  const paused = typeof input.paused === 'boolean' ? input.paused : row.next_refresh_at === null;
  await db.query(
    `UPDATE file_tables SET refresh_minutes = $3,
            next_refresh_at = CASE WHEN $4 THEN NULL WHEN next_refresh_at IS NULL THEN now() ELSE LEAST(next_refresh_at, now() + make_interval(mins => $3)) END
      WHERE team_id = $1 AND name = $2`,
    [teamId, table, minutes, paused],
  );
  return (await fileSources(db, teamId)).get(table)!;
}

/** The columns the table had that the file no longer has. */
function missingColumns(before: { name: string }[], header: string[]): string[] {
  const now = new Set(columnNames(header));
  return before.map((c) => c.name).filter((n) => !now.has(n));
}

/**
 * Reads a table's address again and replaces the table with what it gives.
 * `by`: the person who asked (Refresh now); otherwise the person who set the
 * address, as on a schedule, who must still be an editor or a lead of the
 * team, or the refreshes pause. A failure keeps the table as it was and is
 * kept on the source; on a schedule, the person who set it is told the first
 * time.
 */
export async function refreshSource(
  services: FileServices,
  teamId: string,
  table: string,
  options: { by?: Principal; signal?: AbortSignal } = {},
): Promise<Refreshed> {
  const { db } = services;
  const [row] = await db.query<SourceRow>('SELECT * FROM file_tables WHERE team_id = $1 AND name = $2 AND source_url IS NOT NULL', [teamId, table]);
  if (!row) throw new UserError(`"${table}" is not read from an address.`, 'not_found', 'file_source.none', { p1: table });
  return refreshRow(services, row, options);
}

async function refreshRow(
  services: FileServices,
  row: SourceRow,
  options: { by?: Principal; signal?: AbortSignal },
): Promise<Refreshed> {
  const { db } = services;
  const finish = async (imported: Imported | null, error: UserError | null, pause = false): Promise<Refreshed> => {
    metrics.fileRefreshes.inc({ outcome: error ? 'failed' : 'ok' });
    // Only the source it was: one set again meanwhile (another address) keeps its own state.
    await db.query(
      `UPDATE file_tables SET last_refresh_at = now(), refresh_status = $3, refresh_error = $4, refresh_error_code = $5, refresh_error_params = $6,
              next_refresh_at = CASE WHEN $7 THEN NULL ELSE next_refresh_at END
        WHERE team_id = $1 AND source_id = $2`,
      [
        row.team_id,
        row.source_id,
        error ? 'failed' : 'ok',
        error?.message.slice(0, 1000) ?? null,
        error?.code ?? null,
        error?.params ? JSON.stringify(error.params) : null,
        pause,
      ],
    );
    // On a schedule, the person who set it hears of the first failure; a person who pressed Refresh sees it.
    if (error && !options.by && row.refresh_status !== 'failed' && row.source_by) {
      await notify(db, { userIds: [row.source_by], teamId: row.team_id, kind: 'file.refresh_failed', subject: { href: '/files', table: row.name, host: row.source_host } }).catch(
        () => undefined,
      );
    }
    // Null when the address was stopped meanwhile.
    return { source: (await fileSources(db, row.team_id)).get(row.name) ?? null, imported, error };
  };
  const who = options.by ?? (row.source_by ? await principalFor(db, row.source_by, row.team_id) : null);
  if (!who || who.role === 'viewer') {
    const gone = new UserError('The person who set this address can no longer import files in the team: an editor or a lead sets it again.', 'invalid', 'file_source.person_gone');
    return finish(null, gone, true);
  }
  try {
    const url = new URL(services.pool.box.open(row.source_url));
    const fetched = await fetchSource(url, options.signal);
    const read = await readTableApart(fetched.fileName, fetched.bytes, options.signal);
    const gone = missingColumns(row.columns, read.header);
    if (gone.length) {
      throw new UserError(
        `The file no longer has the column(s) ${gone.join(', ')}, which datasets may read: the table was kept as it was. Put them back, or import the file again replacing the table.`,
        'invalid',
        'file_source.columns_gone',
        { p1: gone.join(', ') },
      );
    }
    if (options.signal?.aborted) throw tooLong();
    const imported = await importTable(db, services.files, services.pool, who, { table: row.name, fileName: fetched.fileName, ...read, replace: true });
    return await finish(imported, null);
  } catch (err) {
    const failure =
      err instanceof UserError && !options.signal?.aborted
        ? err
        : options.signal?.aborted
          ? tooLong()
          : new UserError('The refresh stopped with an unexpected error.', 'invalid', 'file_source.unexpected');
    if (!(err instanceof UserError) && !options.signal?.aborted) log.error('file-sources', 'A refresh stopped with an unexpected error', err);
    return finish(null, failure);
  }
}

function tooLong(): UserError {
  return new UserError(`The refresh took longer than ${REFRESH_LIMIT_MS / 60_000} minutes and was stopped.`, 'invalid', 'file_source.too_long', { p1: REFRESH_LIMIT_MS / 60_000 });
}

/** A refresh on its schedule, as a background job: once (the next one comes at its time), within its limit. */
export const fileRefreshJob: JobHandler<FileServices> = {
  kind: 'file_refresh',
  concurrency: 2,
  timeoutMs: REFRESH_LIMIT_MS,
  maxAttempts: 1,
  backoffMs: () => 0,
  async run(services, job, signal) {
    const [row] = await services.db.query<SourceRow>('SELECT * FROM file_tables WHERE source_id = $1 AND source_url IS NOT NULL', [job.subjectId]);
    // Its address was stopped or set again since it was queued.
    if (!row) return { skipped: true };
    const r = await refreshRow(services, row, { signal });
    if (r.error) throw new Error(r.error.message);
    return { rows: r.imported?.rows ?? null };
  },
};

/** Sources claimed in one go: claiming only queues their refreshes. */
const CLAIM_LIMIT = 50;

/** Queues a refresh of each source whose time came; each claimed first, so two server processes never queue the same one. */
export async function claimDueRefreshes(db: Db, now = new Date()): Promise<number> {
  const due = await db.query<{ source_id: string; team_id: string; refresh_minutes: number }>(
    `SELECT source_id, team_id, refresh_minutes FROM file_tables
      WHERE source_url IS NOT NULL AND next_refresh_at IS NOT NULL AND next_refresh_at <= $1 ORDER BY next_refresh_at LIMIT ${CLAIM_LIMIT}`,
    [now],
  );
  let queued = 0;
  for (const s of due) {
    const claimed = await db.query('UPDATE file_tables SET next_refresh_at = $2 WHERE source_id = $1 AND next_refresh_at <= $3 RETURNING 1', [
      s.source_id,
      new Date(now.getTime() + s.refresh_minutes * 60_000),
      now,
    ]);
    if (!claimed.length) continue;
    await enqueue(db, { kind: fileRefreshJob.kind, subjectId: s.source_id, teamId: s.team_id, dedupeKey: `file_refresh:${s.source_id}:${now.toISOString()}` });
    queued += 1;
  }
  return queued;
}

/** Places of this process that take queued refreshes, and whether one was queued since a place last found none. */
let places = 0;
let woken = false;

/** Tops up this process's places that run queued refreshes; each takes the next as soon as its own ends. */
function wakeRefreshes(services: FileServices): void {
  woken = true;
  while (places < fileRefreshJob.concurrency) {
    places += 1;
    void (async () => {
      try {
        for (;;) {
          if (await runNextJob(services.db, services, fileRefreshJob)) continue;
          if (!woken) break;
          woken = false;
        }
      } catch (err) {
        log.error('file-sources', 'Refreshing tables from their addresses failed', err);
      } finally {
        places -= 1;
      }
    })();
  }
}

/**
 * Checks for sources whose time came every so often (a minute by default) and refreshes them. Refreshes whose process
 * stopped go back to the queue with the extracts' check (src/extracts.ts). The timer never keeps the process alive.
 */
export function startFileRefreshes(services: FileServices, everyMs = 60_000): NodeJS.Timeout {
  let checking = false;
  const once = async () => {
    if (checking) return;
    checking = true;
    try {
      await claimDueRefreshes(services.db);
    } catch (err) {
      log.error('file-sources', 'Refreshing tables from their addresses failed', err);
    } finally {
      checking = false;
    }
    wakeRefreshes(services);
  };
  void once();
  const timer = setInterval(() => void once(), everyMs);
  timer.unref();
  return timer;
}
