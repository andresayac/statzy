import { principalFor, type Principal } from './auth.js';
import { log } from './log.js';
import { datasetsRead } from './catalog.js';
import { pluginKind } from './connectors/kinds.js';
import type { Db } from './db.js';
import { teamLeads } from './notifications.js';
import type { SchemaCheck, SchemaStatus } from './shared/api/datasets.js';
import { Workspace, type Services } from './workspace.js';

export type { SchemaCheck, SchemaStatus } from './shared/api/datasets.js';

/**
 * Whether a dataset still gives the columns it was saved with (DATA-9). Once
 * a day, each dataset in use (read by a dashboard or an extract, certified, or
 * the base of another) is asked for its columns without its rows, and they
 * are compared with the saved ones: a column dropped or renamed in the
 * database is known the next morning by the team's leads, not by a reader
 * looking at an empty chart. Connections that charge for every query
 * (BigQuery, Snowflake: their plugin says so) are left out: there, even a
 * query for no rows is billed.
 */

/** How often a dataset is checked again. */
export const SCHEMA_EVERY_MS = 24 * 60 * 60_000;
/** Datasets checked in one go: the next ones wait for the next look, a few minutes later. */
const BATCH = 10;

interface Column {
  name: string;
  type: string;
}

/** The columns gone, those whose type changed, and the new ones, by name. */
export function compareColumns(saved: readonly Column[], now: readonly Column[]): Pick<SchemaCheck, 'missing' | 'changed' | 'added'> {
  const found = new Map(now.map((c) => [c.name, c.type]));
  const before = new Map(saved.map((c) => [c.name, c.type]));
  return {
    missing: saved.filter((c) => !found.has(c.name)).map((c) => c.name),
    changed: saved.flatMap((c) => {
      const type = found.get(c.name);
      return type !== undefined && c.type && type !== c.type ? [{ name: c.name, was: c.type, now: type }] : [];
    }),
    added: now.filter((c) => !before.has(c.name)).map((c) => ({ name: c.name, type: c.type })),
  };
}

/** The query that gives a dataset's columns without reading its rows, as its connection's SQL writes it. */
export function columnsOnly(dataset: string, dialect: string): string {
  return dialect === 'tsql' ? `SELECT TOP 0 * FROM {{dataset:${dataset}}} AS q` : `SELECT * FROM {{dataset:${dataset}}} AS q LIMIT 0`;
}

/** Writes what a check found, for the dataset. */
export async function recordSchema(
  db: Db,
  datasetId: string,
  found: { status: SchemaStatus; columns?: Column[] | null; missing?: string[]; changed?: SchemaCheck['changed']; added?: SchemaCheck['added']; detail?: string | null },
): Promise<void> {
  await db.query(
    `INSERT INTO dataset_schema (dataset_id, checked_at, status, columns, missing, changed, added, detail) VALUES ($1, now(), $2, $3, $4, $5, $6, $7)
     ON CONFLICT (dataset_id) DO UPDATE SET checked_at = now(), status = EXCLUDED.status, columns = EXCLUDED.columns, missing = EXCLUDED.missing,
       changed = EXCLUDED.changed, added = EXCLUDED.added, detail = EXCLUDED.detail`,
    [
      datasetId,
      found.status,
      found.columns ? JSON.stringify(found.columns) : null,
      JSON.stringify(found.missing ?? []),
      JSON.stringify(found.changed ?? []),
      JSON.stringify(found.added ?? []),
      found.detail?.slice(0, 1000) ?? null,
    ],
  );
}

/** The datasets of a team in use: read by a dashboard or an extract, certified, or the base of another. */
async function inUse(db: Db, teamId: string): Promise<Set<string>> {
  const used = await datasetsRead(db, teamId);
  const rows = await db.query<{ name: string }>(
    `SELECT d.name FROM datasets d WHERE d.team_id = $1 AND (
        d.certified_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM dataset_extracts e WHERE e.dataset_id = d.id)
        OR EXISTS (SELECT 1 FROM datasets o WHERE o.team_id = d.team_id AND d.name = ANY(o.bases)))`,
    [teamId],
  );
  for (const r of rows) used.add(r.name);
  return used;
}

/** Whom a check runs as: whoever last saved the dataset while they may still change it, else one of the team's leads. */
async function checker(db: Db, teamId: string, savedBy: string | null): Promise<Principal | null> {
  const by = savedBy ? await principalFor(db, savedBy, teamId) : null;
  if (by && by.role !== 'viewer') return by;
  for (const lead of await teamLeads(db, teamId)) {
    const who = await principalFor(db, lead, teamId);
    if (who) return who;
  }
  return null;
}

/** Checks the datasets whose day came: each claimed first, so two server processes never check the same one. */
export async function runDueSchemaChecks(services: Services, now = new Date()): Promise<number> {
  const { db } = services;
  const before = new Date(now.getTime() - SCHEMA_EVERY_MS);
  const due = await db.query<{ id: string; name: string; team_id: string; kind: string; updated_by: string | null }>(
    `SELECT d.id, d.name, d.team_id, c.kind, d.updated_by FROM datasets d JOIN connections c ON c.id = d.connection_id
       LEFT JOIN dataset_schema s ON s.dataset_id = d.id
      WHERE s.checked_at IS NULL OR s.checked_at <= $1
      ORDER BY s.checked_at NULLS FIRST LIMIT ${BATCH}`,
    [before],
  );
  const used = new Map<string, Set<string>>();
  let checked = 0;
  for (const d of due) {
    // Claimed by moving when it was checked; its status stays, so a change is told once.
    const claimed = await db.query(
      `INSERT INTO dataset_schema (dataset_id, checked_at, status) VALUES ($1, now(), 'checking')
       ON CONFLICT (dataset_id) DO UPDATE SET checked_at = now() WHERE dataset_schema.checked_at <= $2 RETURNING dataset_id`,
      [d.id, before],
    );
    if (!claimed.length) continue;
    if (!used.has(d.team_id)) used.set(d.team_id, await inUse(db, d.team_id));
    if (!used.get(d.team_id)!.has(d.name)) {
      await recordSchema(db, d.id, { status: 'unused' });
      continue;
    }
    if (pluginKind(d.kind)?.billed) {
      await recordSchema(db, d.id, { status: 'billed' });
      continue;
    }
    const who = await checker(db, d.team_id, d.updated_by);
    if (!who) {
      await recordSchema(db, d.id, { status: 'failed', detail: 'Nobody in the team can check it: it has no lead.' });
      continue;
    }
    await new Workspace(services, who, { lane: 'background' }).checkSchema(d.name).catch((err: unknown) => {
      log.error('dataset-schema', 'A column check failed', err, { dataset: d.id });
    });
    checked += 1;
  }
  return checked;
}

/** Looks for datasets to check every few minutes. The timer never keeps the process alive. */
export function startSchemaChecks(services: Services, everyMs = 10 * 60_000): NodeJS.Timeout {
  let running = false;
  const once = async () => {
    if (running) return;
    running = true;
    try {
      await runDueSchemaChecks(services);
    } catch (err) {
      log.error('dataset-schema', 'The column checks failed', err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void once(), everyMs);
  timer.unref();
  return timer;
}
