import { randomUUID } from 'node:crypto';
import { log } from './log.js';
import type { DuckDBConnection } from '@duckdb/node-api';
import { principalFor, type Principal } from './auth.js';
import { asText, duckType, STAGING_PREFIX, type FileStore } from './connectors/files.js';
import type { ColumnInfo } from './connectors/types.js';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import { checkTableUnused } from './catalog.js';
import { filesConnection, MAX_TABLES_PER_TEAM, TABLE_NAME } from './imports.js';
import { metrics } from './metrics.js';
import { enqueue, requeueStale, runDueJobs, runNextJob, type JobHandler } from './jobs.js';
import { coerceValue, type ParamDef } from './params.js';
import { bindValue, pageOf, WATERMARK_TYPES, WatermarkProblem, watermarkText, type Watermark, type WatermarkType } from './watermark.js';
import { COMBINE_ROW_LIMIT, teamRegion, Workspace, type Services } from './workspace.js';

/**
 * Scheduled extracts (FUE-13): a dataset of the team, of any connection or of
 * an application's tool, runs on a schedule as the lead who set it may read
 * it, and its rows are saved in a table of imported files. Appended, each run
 * with its time (extracted_at), they are a history of what only exists "now"
 * (queues, agents); replacing the table, they are a fast copy of a slow
 * source. The table is read like any imported one.
 */

export { EXTRACT_EVERY, EXTRACT_KEEP, EXTRACT_OVERLAP } from './shared/limits.js';
import { EXTRACT_EVERY, EXTRACT_KEEP, EXTRACT_OVERLAP } from './shared/limits.js';
import type { ExtractMode } from './shared/api/admin.js';
export type { ExtractMode } from './shared/api/admin.js';
/** Rows an extract's table holds at most; past it, a run is refused. */
export const MAX_EXTRACT_ROWS = 1_000_000;
/** The column with the time of each run. */
export const STAMP_COLUMN = 'extracted_at';
/** A run that stopped halfway is taken as over after this long. */
export const RUN_LIMIT_MS = 15 * 60_000;

interface ExtractRow {
  id: string;
  team_id: string;
  dataset_id: string;
  dataset: string;
  table_name: string;
  mode: ExtractMode;
  every_minutes: number;
  keep_days: number | null;
  created_by: string | null;
  created_by_name: string | null;
  next_run_at: string | Date;
  last_run_at: string | Date | null;
  last_status: 'ok' | 'failed' | null;
  last_error: string | null;
  last_rows: number | null;
  paused: boolean;
  watermark_column: string | null;
  watermark_param: string | null;
  watermark_type: WatermarkType | null;
  key_columns: string[];
  overlap_minutes: number;
  start_from: string | null;
  watermark: Watermark | null;
  behind: boolean;
}

const SELECT = `SELECT e.*, d.name AS dataset, u.name AS created_by_name
  FROM dataset_extracts e JOIN datasets d ON d.id = e.dataset_id LEFT JOIN users u ON u.id = e.created_by`;

const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

function view(r: ExtractRow) {
  return {
    id: r.id,
    dataset: r.dataset,
    table: r.table_name,
    mode: r.mode,
    every_minutes: r.every_minutes,
    keep_days: r.keep_days,
    created_by: r.created_by_name,
    next_run_at: iso(r.next_run_at),
    last_run_at: iso(r.last_run_at),
    last_status: r.last_status,
    last_error: r.last_error,
    last_rows: r.last_rows,
    paused: r.paused,
    /** An incremental extract's column and parameter, where it stands (the highest value written), and whether it catches up. */
    incremental:
      r.mode === 'incremental' && r.watermark_type
        ? {
            column: r.watermark_column ?? '',
            param: r.watermark_param ?? '',
            type: r.watermark_type,
            keys: r.key_columns,
            overlap_minutes: r.overlap_minutes,
            start_from: r.start_from,
            watermark: r.watermark ? watermarkText(r.watermark, r.watermark_type) : null,
            behind: r.behind,
          }
        : null,
  };
}
export type ExtractView = ReturnType<typeof view>;

/** Runs of an extract kept in the list: the latest, newest first. */
const RECENT_RUNS = 8;

/** A run of an extract that waits for a place or goes on now, null when none does. */
export type ExtractRunState = 'queued' | 'running' | null;

export async function listExtracts(
  db: Db,
  teamId: string,
): Promise<(ExtractView & { recent: { ok: boolean; at: string | null }[]; run_state: ExtractRunState })[]> {
  const list = (await db.query<ExtractRow>(`${SELECT} WHERE e.team_id = $1 ORDER BY d.name, e.table_name`, [teamId])).map(view);
  // Runs not over yet: the page shows them and asks again until they end.
  const pending = await db.query<{ subject_id: string; state: 'queued' | 'running' }>(
    "SELECT subject_id, state FROM jobs WHERE kind = 'extract' AND team_id = $1 AND state IN ('queued', 'running')",
    [teamId],
  );
  // How the last runs on a schedule went (src/jobs.ts), to see at a glance whether one fails now and then.
  const runs = await db.query<{ subject_id: string; state: string; finished_at: string | Date | null }>(
    `SELECT subject_id, state, finished_at FROM jobs WHERE kind = 'extract' AND team_id = $1 AND state IN ('done', 'failed', 'dead') ORDER BY created_at DESC LIMIT 500`,
    [teamId],
  );
  return list.map((e) => ({
    ...e,
    run_state: pending.find((p) => p.subject_id === e.id && p.state === 'running')
      ? ('running' as const)
      : pending.some((p) => p.subject_id === e.id)
        ? ('queued' as const)
        : null,
    recent: runs
      .filter((r) => r.subject_id === e.id)
      .slice(0, RECENT_RUNS)
      .map((r) => ({ ok: r.state === 'done', at: r.finished_at ? new Date(r.finished_at).toISOString() : null })),
  }));
}

function every(v: unknown): number {
  if (!(EXTRACT_EVERY as readonly unknown[]).includes(v)) {
    throw new UserError(`How often must be one of ${EXTRACT_EVERY.join(', ')} minutes.`, 'invalid', 'extract.bad_every', { p1: EXTRACT_EVERY.join(', ') });
  }
  return v as number;
}

function keep(v: unknown, mode: ExtractMode): number | null {
  if (mode !== 'append') return null;
  if (!(EXTRACT_KEEP as readonly unknown[]).includes(v)) {
    throw new UserError(`An extract that adds its rows keeps them ${EXTRACT_KEEP.join(', ')} days.`, 'invalid', 'extract.bad_keep', { p1: EXTRACT_KEEP.join(', ') });
  }
  return v as number;
}

/** A column of a dataset's result, as written in it: anything but empty, too long, or with control characters. */
const COLUMN = /^[^\u0000-\u001f]{1,128}$/;
/** Key columns an incremental extract may name at most. */
const MAX_KEYS = 8;

/** How an incremental extract reads, as a lead sets it: checked against the dataset's parameters. */
interface Incremental {
  column: string;
  param: string;
  type: WatermarkType;
  keys: string[];
  overlap: number;
  start: string;
}

/** The parameters a dataset declares now. */
async function datasetParams(db: Db, datasetId: string): Promise<ParamDef[]> {
  const [row] = await db.query<{ parameters: ParamDef[] }>('SELECT parameters FROM datasets WHERE id = $1', [datasetId]);
  return row?.parameters ?? [];
}

/** The parameter that receives the watermark: of type date, datetime or int. */
function watermarkParam(params: ParamDef[], name: unknown): ParamDef & { type: WatermarkType } {
  const def = params.find((p) => p.name === name);
  if (!def || !(WATERMARK_TYPES as readonly string[]).includes(def.type)) {
    const fit = params.filter((p) => (WATERMARK_TYPES as readonly string[]).includes(p.type)).map((p) => p.name);
    throw new UserError(
      `Choose a parameter of the dataset of type date, datetime or int, which each run gives the watermark${fit.length ? ` (${fit.join(', ')})` : ': this dataset has none, add one such as {since:DateTime}'}.`,
      'invalid',
      'extract.watermark_param',
      { p1: fit.join(', ') || '—' },
    );
  }
  return def as ParamDef & { type: WatermarkType };
}

/** A value of the watermark's parameter, as the parameter takes it; refused with `code` when it is not one. */
function paramValue(def: ParamDef, value: unknown, code: string): string {
  let v: unknown;
  try {
    v = value === undefined || value === '' ? null : coerceValue(def, typeof value === 'string' ? value.trim() : value);
  } catch {
    v = null;
  }
  if (v === null) {
    const like = def.type === 'date' ? '2026-01-01' : def.type === 'datetime' ? '2026-01-01 00:00:00' : '0';
    throw new UserError(`Give a value of "${def.name}" as it takes it, such as ${like}.`, 'invalid', code, { p1: def.name, p2: like });
  }
  return String(v);
}

function incrementalOf(params: ParamDef[], raw: unknown): Incremental {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const column = typeof r['column'] === 'string' ? r['column'].trim() : '';
  if (!COLUMN.test(column)) {
    throw new UserError('Name the column of the dataset that dates or numbers its rows: the watermark is its highest value.', 'invalid', 'extract.watermark_column');
  }
  const def = watermarkParam(params, r['param']);
  const keys = Array.isArray(r['keys']) ? [...new Set(r['keys'].map((k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean))] : [];
  if (keys.length > MAX_KEYS || keys.some((k) => !COLUMN.test(k))) {
    throw new UserError(`Name up to ${MAX_KEYS} key columns, as the dataset gives them.`, 'invalid', 'extract.key_columns', { p1: MAX_KEYS });
  }
  const overlap = r['overlap_minutes'] === undefined ? 0 : r['overlap_minutes'];
  if (!(EXTRACT_OVERLAP as readonly unknown[]).includes(overlap)) {
    throw new UserError(`Read again ${EXTRACT_OVERLAP.join(', ')} minutes before the watermark.`, 'invalid', 'extract.bad_overlap', { p1: EXTRACT_OVERLAP.join(', ') });
  }
  if (overlap && (!keys.length || def.type === 'int')) {
    throw new UserError(
      'Reading rows again before the watermark needs a column of dates or times and key columns, so each row read again replaces its copy instead of adding another.',
      'invalid',
      'extract.overlap_needs_key',
    );
  }
  return { column, param: def.name, type: def.type, keys, overlap: overlap as number, start: paramValue(def, r['start_from'], 'extract.start_from') };
}

/** A lead sets a dataset to be saved on a schedule into a new table; its first run is at once. */
export async function createExtract(
  db: Db,
  who: Principal,
  input: { dataset: unknown; table: unknown; mode: unknown; every_minutes: unknown; keep_days?: unknown; incremental?: unknown },
): Promise<ExtractView> {
  const mode = input.mode === 'append' || input.mode === 'replace' || input.mode === 'incremental' ? input.mode : null;
  if (!mode) throw new UserError('Choose append (a history), replace (a copy) or incremental (new rows only).', 'invalid', 'extract.bad_mode');
  const table = typeof input.table === 'string' ? input.table.trim() : '';
  if (!TABLE_NAME.test(table)) {
    throw new UserError('Name the table with lowercase letters, digits and underscores, starting with a letter.', 'invalid', 'import.table_name');
  }
  const [ds] = await db.query<{ id: string }>('SELECT id FROM datasets WHERE team_id = $1 AND name = $2', [who.teamId, input.dataset]);
  if (!ds) throw new UserError(`There is no dataset "${String(input.dataset)}" in this team.`, 'not_found', 'dataset.not_found', { p1: String(input.dataset) });
  const inc = mode === 'incremental' ? incrementalOf(await datasetParams(db, ds.id), input.incremental) : null;
  if ((await db.query('SELECT 1 FROM file_tables WHERE team_id = $1 AND name = $2', [who.teamId, table])).length) {
    throw new UserError(`There is already a table "${table}". Choose another name for the extract's.`, 'invalid', 'import.table_exists', { p1: table });
  }
  const [count] = await db.query<{ n: number }>(
    `SELECT (SELECT count(*) FROM file_tables WHERE team_id = $1) + (SELECT count(*) FROM dataset_extracts e WHERE e.team_id = $1
       AND NOT EXISTS (SELECT 1 FROM file_tables f WHERE f.team_id = e.team_id AND f.name = e.table_name))::int AS n`,
    [who.teamId],
  );
  if ((count?.n ?? 0) >= MAX_TABLES_PER_TEAM) {
    throw new UserError(`A team can keep ${MAX_TABLES_PER_TEAM} imported tables. Delete one first.`, 'invalid', 'import.too_many_tables', { max: MAX_TABLES_PER_TEAM });
  }
  const id = randomUUID();
  try {
    await db.query(
      `INSERT INTO dataset_extracts (id, team_id, dataset_id, table_name, mode, every_minutes, keep_days, created_by,
                                     watermark_column, watermark_param, watermark_type, key_columns, overlap_minutes, start_from)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        id,
        who.teamId,
        ds.id,
        table,
        mode,
        every(input.every_minutes),
        keep(input.keep_days, mode),
        who.userId,
        inc?.column ?? null,
        inc?.param ?? null,
        inc?.type ?? null,
        inc?.keys ?? [],
        inc?.overlap ?? 0,
        inc?.start ?? null,
      ],
    );
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw new UserError(`Another extract already fills "${table}".`, 'invalid', 'import.table_exists', { p1: table });
    throw err;
  }
  return (await listExtracts(db, who.teamId)).find((e) => e.id === id)!;
}

async function findExtract(db: Db, teamId: string, id: string): Promise<ExtractRow> {
  const rows = /^[0-9a-f-]{36}$/i.test(id) ? await db.query<ExtractRow>(`${SELECT} WHERE e.team_id = $1 AND e.id = $2`, [teamId, id]) : [];
  if (!rows[0]) throw new UserError('This extract does not exist.', 'not_found', 'extract.not_found');
  return rows[0];
}

/**
 * How often it runs, how long it keeps rows, and whether it is paused. Taking it back from a pause runs it at once.
 * read_from (an incremental extract): the rows from that value on leave the table and the next run, at once, reads
 * them again; it is where a wrong watermark is put right.
 */
export async function updateExtract(
  db: Db,
  teamId: string,
  id: string,
  input: { every_minutes?: unknown; keep_days?: unknown; paused?: unknown; read_from?: unknown },
  store?: FileStore,
): Promise<ExtractView> {
  const e = await findExtract(db, teamId, id);
  if (input.read_from !== undefined) {
    if (e.mode !== 'incremental' || !e.watermark_column || !e.watermark_type) {
      throw new UserError('Only an incremental extract reads again from a value.', 'invalid', 'extract.not_incremental');
    }
    const def = watermarkParam(await datasetParams(db, e.dataset_id), e.watermark_param);
    const from = paramValue(def, input.read_from, 'extract.start_from');
    const cast = e.watermark_type === 'int' ? 'HUGEINT' : e.watermark_type === 'date' ? 'DATE' : 'TIMESTAMP';
    if (store) {
      await store.use(teamId, async (conn) => {
        if (!(await columnsOf(conn, e.table_name)).some((c) => c.name === e.watermark_column)) return;
        await conn.run(`DELETE FROM ${quote(e.table_name)} WHERE TRY_CAST(${quote(e.watermark_column!)} AS ${cast}) >= TRY_CAST(${literal(from)} AS ${cast})`);
      });
      const counted = await store.use(teamId, async (conn) =>
        (await columnsOf(conn, e.table_name)).length ? Number((await conn.runAndReadAll(`SELECT count(*) FROM ${quote(e.table_name)}`)).getRowsJson()[0]![0]) : null,
      );
      if (counted !== null) await db.query('UPDATE file_tables SET rows = $3 WHERE team_id = $1 AND name = $2', [teamId, e.table_name, counted]);
      await db.query("UPDATE connections SET updated_at = now() WHERE team_id = $1 AND kind = 'files'", [teamId]);
    }
    await db.query('UPDATE dataset_extracts SET start_from = $2, watermark = NULL, behind = false, next_run_at = now() WHERE id = $1', [e.id, from]);
  }
  const minutes = input.every_minutes === undefined ? e.every_minutes : every(input.every_minutes);
  const days = input.keep_days === undefined ? e.keep_days : keep(input.keep_days, e.mode);
  const paused = typeof input.paused === 'boolean' ? input.paused : e.paused;
  await db.query(
    `UPDATE dataset_extracts SET every_minutes = $3, keep_days = $4, paused = $5,
            next_run_at = CASE WHEN paused AND NOT $5 THEN now() ELSE next_run_at END
      WHERE team_id = $1 AND id = $2`,
    [teamId, id, minutes, days, paused],
  );
  return (await listExtracts(db, teamId)).find((x) => x.id === id)!;
}

/** Deletes an extract; its table stays (it is the history) unless asked to go too. */
export async function deleteExtract(db: Db, store: FileStore, teamId: string, id: string, dropTable: boolean): Promise<void> {
  const e = await findExtract(db, teamId, id);
  // Its table goes too only when no dataset reads it, as for an imported file.
  if (dropTable) await checkTableUnused(db, teamId, e.table_name);
  await db.query('DELETE FROM dataset_extracts WHERE id = $1', [e.id]);
  if (dropTable) {
    await store.use(teamId, (conn) => conn.run(`DROP TABLE IF EXISTS ${quote(e.table_name)}`));
    await db.query('DELETE FROM file_tables WHERE team_id = $1 AND name = $2', [teamId, e.table_name]);
    await db.query("UPDATE connections SET updated_at = now() WHERE team_id = $1 AND kind = 'files'", [teamId]);
  }
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** A moment as the team reads it (its time zone), the way DuckDB takes a timestamp, to the millisecond: each run its own. */
function localStamp(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(at);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p['year']}-${p['month']}-${p['day']} ${p['hour'] === '24' ? '00' : p['hour']}:${p['minute']}:${p['second']}.${String(at.getMilliseconds()).padStart(3, '0')}`;
}

/** The columns of a table of the team's files, as DuckDB has them. */
async function columnsOf(conn: DuckDBConnection, table: string): Promise<{ name: string; type: string }[]> {
  const r = await conn.runAndReadAll("SELECT column_name, data_type FROM duckdb_columns() WHERE schema_name = 'main' AND table_name = $1 ORDER BY column_index", [table]);
  return (r.getRowsJson() as [string, string][]).map(([name, type]) => ({ name, type }));
}

/**
 * Writes a run's rows into the extract's table, with the time of the run:
 * appended (and rows older than it keeps dropped) or replacing it. An
 * appended table keeps its columns: a dataset whose columns changed is
 * refused instead of mixing two shapes.
 */
async function writeRows(
  store: FileStore,
  teamId: string,
  e: Pick<ExtractRow, 'table_name' | 'mode' | 'keep_days' | 'dataset' | 'key_columns' | 'watermark_column'>,
  columns: ColumnInfo[],
  rows: unknown[][],
  stamp: string,
  cutoff: string | null,
): Promise<{ rows: number; columns: { name: string; type: string }[] }> {
  // Rows of an incremental extract with keys replace those with the same key; of one read, the newest of each key.
  const keys = e.mode === 'incremental' ? e.key_columns : [];
  const newest = keys.length
    ? ` QUALIFY row_number() OVER (PARTITION BY ${keys.map(quote).join(', ')} ORDER BY ${quote(e.watermark_column ?? keys[0]!)} DESC NULLS LAST) = 1`
    : '';
  if (columns.some((c) => c.name === STAMP_COLUMN)) {
    throw new UserError(`The dataset has a column "${STAMP_COLUMN}", which the extract adds with the time of each run: rename it in the dataset.`, 'invalid', 'extract.stamp_taken', {
      p1: STAMP_COLUMN,
    });
  }
  return store.use(teamId, async (conn) => {
    const staging = `${STAGING_PREFIX}${randomUUID().replace(/-/g, '')}`;
    const types = columns.map((c) => {
      const t = duckType(c.type);
      return t.endsWith('[]') ? 'VARCHAR' : t;
    });
    await conn.run(`CREATE TABLE ${quote(staging)} (${[...columns.map((c, i) => `${quote(c.name)} ${types[i]}`), `${quote(STAMP_COLUMN)} TIMESTAMP`].join(', ')})`);
    try {
      const appender = await conn.createAppender(staging);
      try {
        for (const row of rows) {
          for (let i = 0; i < columns.length; i++) {
            const v = row[i];
            if (v === null || v === undefined) appender.appendNull();
            else appender.appendVarchar(asText(v));
          }
          appender.appendVarchar(stamp);
          appender.endRow();
        }
        appender.flushSync();
      } finally {
        appender.closeSync();
      }
      const existing = await columnsOf(conn, e.table_name);
      await conn.run('BEGIN TRANSACTION');
      try {
        if (e.mode === 'replace' || !existing.length) {
          await conn.run(`CREATE OR REPLACE TABLE ${quote(e.table_name)} AS SELECT * FROM ${quote(staging)}${newest}`);
        } else {
          const fresh = await columnsOf(conn, staging);
          const same = fresh.length === existing.length && fresh.every((c, i) => c.name === existing[i]!.name && c.type === existing[i]!.type);
          if (!same) {
            throw new UserError(
              `The columns of "${e.dataset}" changed since its extract began (${existing.map((c) => c.name).join(', ')}): start a new extract into another table.`,
              'invalid',
              'extract.columns_changed',
              { p1: e.dataset },
            );
          }
          if (keys.length) {
            const same = keys.map((k) => `${quote(e.table_name)}.${quote(k)} IS NOT DISTINCT FROM s.${quote(k)}`).join(' AND ');
            await conn.run(`DELETE FROM ${quote(e.table_name)} USING ${quote(staging)} AS s WHERE ${same}`);
          }
          await conn.run(`INSERT INTO ${quote(e.table_name)} SELECT * FROM ${quote(staging)}${newest}`);
          if (cutoff) await conn.run(`DELETE FROM ${quote(e.table_name)} WHERE ${quote(STAMP_COLUMN)} < ${literal(cutoff)}::TIMESTAMP`);
        }
        const counted = Number((await conn.runAndReadAll(`SELECT count(*) FROM ${quote(e.table_name)}`)).getRowsJson()[0]![0]);
        if (counted > MAX_EXTRACT_ROWS) {
          throw new UserError(`"${e.table_name}" would hold more than ${MAX_EXTRACT_ROWS.toLocaleString('en-US')} rows: keep fewer days, or aggregate the dataset.`, 'invalid', 'extract.too_many_rows', {
            p1: e.table_name,
            p2: MAX_EXTRACT_ROWS,
          });
        }
        await conn.run(`COMMENT ON TABLE ${quote(e.table_name)} IS ${literal(`Extract of ${e.dataset}`.slice(0, 200))}`);
        await conn.run('COMMIT');
        return { rows: counted, columns: await columnsOf(conn, e.table_name) };
      } catch (err) {
        await conn.run('ROLLBACK').catch(() => undefined);
        throw err;
      }
    } finally {
      await conn.run(`DROP TABLE IF EXISTS ${quote(staging)}`).catch(() => undefined);
    }
  });
}

export type ExtractServices = Services & { files: FileStore };

/**
 * Runs one extract now, as the person who set it: their dataset rows, read
 * fresh, into the table. Returns how it went; a person no longer in the team
 * pauses it.
 */
/**
 * Runs one extract now. `signal` stops it (its time ran out): the query is cancelled and nothing is
 * written, so a run past its limit never goes on writing behind the next one.
 */
export async function runExtract(services: ExtractServices, id: string, teamId: string, signal?: AbortSignal): Promise<ExtractView> {
  const { db } = services;
  const e = await findExtract(db, teamId, id);
  const finish = async (status: 'ok' | 'failed', error: string | null, rows: number | null, pause = false) => {
    metrics.extracts.inc({ outcome: status });
    await db.query(
      `UPDATE dataset_extracts SET last_run_at = now(), last_status = $2, last_error = $3, last_rows = COALESCE($4, last_rows), paused = paused OR $5 WHERE id = $1`,
      [e.id, status, error, rows, pause],
    );
    return (await listExtracts(db, teamId)).find((x) => x.id === e.id)!;
  };
  const who = e.created_by ? await principalFor(db, e.created_by, teamId) : null;
  if (!who) return finish('failed', 'The person who set this extract is no longer in the team: a lead sets it again.', null, true);
  try {
    const region = await teamRegion(services, teamId);
    const now = new Date();
    const stamp = localStamp(now, region.timeZone);
    const cutoff = e.keep_days ? localStamp(new Date(now.getTime() - e.keep_days * 86_400_000), region.timeZone) : null;
    const ws = new Workspace(services, who, { lane: 'background' });
    if (e.mode === 'incremental') return finish('ok', null, await runIncremental(services, ws, e, who.userId, stamp, signal));
    const result = await ws.datasetRows(e.dataset, {}, signal, { fresh: true, limit: COMBINE_ROW_LIMIT });
    if (signal?.aborted) throw tooLong();
    if (result.truncated) {
      const limit = await ws.combineLimit(e.dataset);
      throw new UserError(`"${e.dataset}" gives more than ${limit.toLocaleString('en-US')} rows (or bytes) in a run: aggregate or filter it.`, 'invalid', 'extract.run_too_many', {
        p1: e.dataset,
        p2: limit,
      });
    }
    // The table belongs to the connection of imported files, made if the team has none yet.
    await filesConnection(db, services.pool, teamId);
    const written = await writeRows(services.files, teamId, e, result.columns, result.rows, stamp, cutoff);
    await db.query(
      `INSERT INTO file_tables (team_id, name, file_name, rows, columns, imported_by, imported_at) VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (team_id, name) DO UPDATE SET file_name = EXCLUDED.file_name, rows = EXCLUDED.rows, columns = EXCLUDED.columns, imported_by = EXCLUDED.imported_by, imported_at = now()`,
      [teamId, e.table_name, `${e.dataset} (extract)`, written.rows, JSON.stringify(written.columns), who.userId],
    );
    // The connection's tables changed: the next query sees them, not a cached result.
    await db.query("UPDATE connections SET updated_at = now() WHERE team_id = $1 AND kind = 'files'", [teamId]);
    return finish('ok', null, result.rows.length);
  } catch (err) {
    const failure = signal?.aborted ? tooLong() : err;
    const message = failure instanceof UserError ? failure.message : 'The extract stopped with an unexpected error.';
    if (!(failure instanceof UserError)) log.error('extracts', 'An extract stopped with an unexpected error', err, { extract: e.id });
    return finish('failed', message.slice(0, 1000), null);
  }
}

/**
 * A run of an incremental extract: the dataset read from the watermark on (less the overlap), the rows after it (all
 * of them, with keys) written, and the watermark moved to the highest value written. A run cut at its limit writes
 * the rows before the last value it read and the next run comes at once, so a backlog catches up run by run.
 * Returns the rows written.
 */
async function runIncremental(services: ExtractServices, ws: Workspace, e: ExtractRow, userId: string, stamp: string, signal?: AbortSignal): Promise<number> {
  const { db } = services;
  const def = watermarkParam(await datasetParams(db, e.dataset_id), e.watermark_param);
  if (def.type !== e.watermark_type) {
    throw new UserError(`The parameter "${def.name}" of "${e.dataset}" changed type since the extract began: set the extract again.`, 'invalid', 'extract.watermark_changed', {
      p1: def.name,
      p2: e.dataset,
    });
  }
  const type = def.type;
  const from = e.watermark ? bindValue(e.watermark, type, e.overlap_minutes) : e.start_from!;
  const result = await ws.datasetRows(e.dataset, { [def.name]: from }, signal, { fresh: true, limit: COMBINE_ROW_LIMIT });
  if (signal?.aborted) throw tooLong();
  const names = result.columns.map((c) => c.name);
  const index = names.indexOf(e.watermark_column!);
  const missing = [e.watermark_column!, ...e.key_columns].filter((c) => !names.includes(c));
  if (index < 0 || missing.length) {
    throw new UserError(`"${e.dataset}" gives no column ${missing.join(', ')} (it gives ${names.join(', ')}).`, 'invalid', 'extract.column_missing', {
      p1: e.dataset,
      p2: missing.join(', '),
      p3: names.join(', '),
    });
  }
  let page;
  try {
    page = pageOf(result.rows, index, type, e.watermark, e.key_columns.length > 0, result.truncated);
  } catch (err) {
    if (!(err instanceof WatermarkProblem)) throw err;
    const limit = await ws.combineLimit(e.dataset);
    if (err.reason === 'type') {
      throw new UserError(`"${e.watermark_column}" holds values that are not ${type === 'int' ? 'whole numbers' : type === 'date' ? 'dates' : 'dates and times'}, such as "${err.example}".`, 'invalid', 'extract.watermark_type', {
        p1: e.watermark_column!,
        p2: err.example,
      });
    }
    if (err.reason === 'not_ordered') {
      throw new UserError(
        `"${e.dataset}" gives more than ${limit.toLocaleString('en-US')} rows from ${from}, not in order of "${e.watermark_column}": order them by it (ORDER BY ${e.watermark_column}) so the extract can read them run by run.`,
        'invalid',
        'extract.not_ordered',
        { p1: e.dataset, p2: limit, p3: from, p4: e.watermark_column! },
      );
    }
    throw new UserError(
      `More than ${limit.toLocaleString('en-US')} rows of "${e.dataset}" share the value ${err.example} of "${e.watermark_column}" (or are read again before it): a run cannot get past them. Choose a column with more distinct values, or read again less before the watermark.`,
      'invalid',
      'extract.watermark_stuck',
      { p1: limit, p2: e.dataset, p3: err.example, p4: e.watermark_column! },
    );
  }
  await filesConnection(db, services.pool, e.team_id);
  // A run with nothing new leaves the table as it is.
  if (page.rows.length) {
    const written = await writeRows(services.files, e.team_id, e, result.columns, page.rows, stamp, null);
    await db.query(
      `INSERT INTO file_tables (team_id, name, file_name, rows, columns, imported_by, imported_at) VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (team_id, name) DO UPDATE SET file_name = EXCLUDED.file_name, rows = EXCLUDED.rows, columns = EXCLUDED.columns, imported_by = EXCLUDED.imported_by, imported_at = now()`,
      [e.team_id, e.table_name, `${e.dataset} (extract)`, written.rows, JSON.stringify(written.columns), userId],
    );
    await db.query("UPDATE connections SET updated_at = now() WHERE team_id = $1 AND kind = 'files'", [e.team_id]);
  }
  // Behind: the next run comes at the next check, not at its time.
  await db.query('UPDATE dataset_extracts SET watermark = $2, behind = $3, next_run_at = CASE WHEN $3 THEN now() ELSE next_run_at END WHERE id = $1', [
    e.id,
    page.watermark,
    page.behind,
  ]);
  return page.rows.length;
}

function tooLong(): UserError {
  return new UserError(`The extract took longer than ${RUN_LIMIT_MS / 60_000} minutes and was stopped: aggregate or filter its dataset.`, 'invalid', 'extract.too_long', {
    p1: RUN_LIMIT_MS / 60_000,
  });
}

/** An extract run on its schedule, as a background job: once (a second run could append its rows twice), within its time limit. */
export const extractJob: JobHandler<ExtractServices> = {
  kind: 'extract',
  concurrency: 2,
  timeoutMs: RUN_LIMIT_MS,
  maxAttempts: 1,
  backoffMs: () => 0,
  async run(services, job, signal) {
    const v = await runExtract(services, job.subjectId!, job.teamId!, signal);
    if (v.last_status === 'failed') throw new Error(v.last_error ?? 'The extract failed.');
    return { rows: v.last_rows };
  },
};

/** Extracts claimed in one go: claiming only queues their runs, so it is quick. */
const CLAIM_LIMIT = 50;

/** Queues a run of each extract whose time came; each claimed first, so two server processes never queue the same one. */
export async function claimDueExtracts(services: ExtractServices, now = new Date()): Promise<number> {
  const { db } = services;
  const due = await db.query<{ id: string; team_id: string; every_minutes: number }>(
    `SELECT id, team_id, every_minutes FROM dataset_extracts WHERE NOT paused AND next_run_at <= $1 ORDER BY next_run_at LIMIT ${CLAIM_LIMIT}`,
    [now],
  );
  let queued = 0;
  for (const e of due) {
    // Claimed by moving its next run past now: another process that read it as due finds it is not any more.
    const claimed = await db.query('UPDATE dataset_extracts SET next_run_at = $2 WHERE id = $1 AND next_run_at <= $3 AND NOT paused RETURNING id', [
      e.id,
      new Date(now.getTime() + e.every_minutes * 60_000),
      now,
    ]);
    if (!claimed.length) continue;
    // One job per extract and time it was due: a second process that claimed it too adds nothing.
    await enqueue(db, { kind: 'extract', subjectId: e.id, teamId: e.team_id, dedupeKey: `extract:${e.id}:${now.toISOString()}` });
    queued += 1;
  }
  return queued;
}

/** Places of this process that take queued extract runs, and whether a run was queued since one last found none. */
let places = 0;
let woken = false;

/**
 * Tops up this process's places that run queued extracts, up to their number. Each takes the next run as soon as its
 * own ends, so one slow extract holds only its place, and stops when none is left.
 */
export function wakeExtractRuns(services: ExtractServices): void {
  woken = true;
  while (places < extractJob.concurrency) {
    places += 1;
    void (async () => {
      try {
        for (;;) {
          if (await runNextJob(services.db, services, extractJob)) continue;
          // A run queued while this place found none is taken now, not at the next check.
          if (!woken) break;
          woken = false;
        }
      } catch (err) {
        log.error('extracts', 'Running the queued extracts failed', err);
      } finally {
        places -= 1;
      }
    })();
  }
}

/**
 * Runs an extract now (Run now, and the first run of a new one) in the background: the request ends at once and the
 * list shows the run until it ends. Its schedule starts again from now. A run already waiting or going on is not
 * added to: a second click runs it once.
 */
export async function queueExtractRun(services: ExtractServices, id: string, teamId: string): Promise<ExtractView & { run_state: ExtractRunState }> {
  const { db } = services;
  const e = await findExtract(db, teamId, id);
  await db.query('UPDATE dataset_extracts SET next_run_at = now() + make_interval(mins => every_minutes) WHERE id = $1', [e.id]);
  const pending = await db.query("SELECT 1 FROM jobs WHERE kind = 'extract' AND subject_id = $1 AND state IN ('queued', 'running') LIMIT 1", [e.id]);
  // The key holds off two clicks at the same moment, which both found none waiting.
  if (!pending.length) await enqueue(db, { kind: 'extract', subjectId: e.id, teamId, dedupeKey: `extract:${e.id}:now:${Math.floor(Date.now() / 10_000)}` });
  wakeExtractRuns(services);
  return (await listExtracts(db, teamId)).find((x) => x.id === e.id)!;
}

/** Queues the extracts whose time came and runs the queued ones until none is left. */
export async function runDueExtracts(services: ExtractServices, now = new Date(), runLimitMs = RUN_LIMIT_MS): Promise<number> {
  await claimDueExtracts(services, now);
  // Past its limit a run is cancelled, not only left behind: it would go on writing while the next one runs.
  return runDueJobs(services.db, services, [{ ...extractJob, timeoutMs: runLimitMs }]);
}

/**
 * Checks for extracts whose time came every so often (a minute by default). Every check queues their runs, whatever
 * is running, and tops up the places that run them: each takes the next run as soon as its own ends, so one slow
 * extract holds only its place. The timer never keeps the process alive.
 */
export function startExtracts(services: ExtractServices, everyMs = 60_000): NodeJS.Timeout {
  let checking = false;
  const once = async () => {
    if (checking) return;
    checking = true;
    try {
      await requeueStale(services.db, () => extractJob.maxAttempts);
      await claimDueExtracts(services);
    } catch (err) {
      log.error('extracts', 'Running the queued extracts failed', err);
    } finally {
      checking = false;
    }
    wakeExtractRuns(services);
  };
  void once();
  const timer = setInterval(() => void once(), everyMs);
  timer.unref();
  return timer;
}
