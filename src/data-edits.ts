import type { Principal } from './auth.js';
import { audit } from './audit.js';
import { accessOf } from './connection-access.js';
import { Dashboards, type PlatformServices, type VersionRef } from './dashboards/service.js';
import { UserError } from './errors.js';

/**
 * Changing data from a dashboard: a row of a table of the team's imported
 * files (Data › Files), such as each person's schedule, which the page lets
 * people change.
 *
 * The page declares what may change ("edits": the table, the columns that
 * name a row, the columns that change), and a pt-table names one with
 * edit="name". What the frame asks is checked here against that declaration,
 * the table and its columns as they are now, and each value's type; the frame
 * runs code people and the assistant wrote, so nothing it says is taken on
 * trust. A row that does not exist yet is added.
 *
 * Team members who are not viewers may change data, on a version of the
 * dashboard they can see. Never through a share link. Every change is in the
 * activity log.
 */

/** What may come in a key or a value: text, numbers, yes/no, or empty. */
type Cell = string | number | boolean | null;

const MAX_TEXT = 1000;

function cells(input: unknown, what: string): Record<string, Cell> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new UserError(`Send the ${what} as an object of columns.`, 'invalid', 'data_edit.bad_request');
  }
  const out: Record<string, Cell> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    else if (typeof v === 'string') {
      if (v.length > MAX_TEXT) throw new UserError(`The value of "${k}" is too long (at most ${MAX_TEXT} characters).`, 'invalid', 'data_edit.too_long', { p1: k, p2: MAX_TEXT });
      // An emptied cell is an empty value.
      out[k] = v.trim() === '' ? null : v;
    } else throw new UserError(`The value of "${k}" is not text, a number or empty.`, 'invalid', 'data_edit.bad_value', { p1: k, p2: '' });
  }
  return out;
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * Edits of one table, one after another. Two first edits of the same key at once would each find no row and each add
 * one (a table made from a file has no unique key); the file store lives in one process, so a queue there is enough.
 */
const editing = new Map<string, Promise<unknown>>();
async function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const before = editing.get(key) ?? Promise.resolve();
  const run = before.then(fn, fn);
  const settled = run.catch(() => undefined);
  editing.set(key, settled);
  try {
    return await run;
  } finally {
    if (editing.get(key) === settled) editing.delete(key);
  }
}

export async function editDashboardData(
  services: PlatformServices,
  who: Principal,
  input: { dashboard: string; version?: VersionRef; edit: string; key: unknown; values: unknown },
): Promise<{ table: string; inserted: boolean; rows: number }> {
  if (who.role === 'viewer') throw new UserError('Viewers cannot change data. Ask an editor or a team lead.', 'forbidden', 'data_edit.viewer');
  const store = services.files;
  if (!store) throw new UserError('Imported files are not available on this installation.', 'invalid', 'import.unavailable');
  // The version the person is looking at, which they must be able to see.
  const dashboard = await new Dashboards(services, who).get(input.dashboard, input.version ?? 'published');
  const def = Object.hasOwn(dashboard.doc.edits ?? {}, input.edit) ? dashboard.doc.edits![input.edit] : undefined;
  if (!def) throw new UserError(`This dashboard lets nobody change "${input.edit}".`, 'not_found', 'data_edit.no_edit', { p1: input.edit });

  const key = cells(input.key, 'key');
  const values = cells(input.values, 'values');
  const keyNames = Object.keys(key).sort();
  if (keyNames.join('\n') !== [...def.key].sort().join('\n')) {
    throw new UserError(`Name the row by ${def.key.join(', ')}.`, 'invalid', 'data_edit.bad_key', { p1: def.key.join(', ') });
  }
  if (Object.values(key).some((v) => v === null)) throw new UserError('A row is named by values, not empty ones.', 'invalid', 'data_edit.empty_key');
  const changed = Object.keys(values);
  const refused = changed.filter((c) => !def.columns.includes(c));
  if (!changed.length || refused.length) {
    throw new UserError(`Only ${def.columns.join(', ')} may change here.`, 'invalid', 'data_edit.bad_column', { p1: def.columns.join(', ') });
  }

  const known = await services.db.query<{ host: string | null }>('SELECT source_host AS host FROM file_tables WHERE team_id = $1 AND name = $2', [who.teamId, def.table]);
  if (!known.length) throw new UserError(`The team has no imported table "${def.table}".`, 'not_found', 'data_edit.no_table', { p1: def.table });
  // Its next refresh would undo the change: the file at the address is where it changes.
  if (known[0]!.host) {
    throw new UserError(`"${def.table}" is read again from ${known[0]!.host} on a schedule: change the file there.`, 'invalid', 'data_edit.from_address', { p1: def.table, p2: known[0]!.host });
  }
  // Whoever cannot read the imported files (an area with no access to them) does not change them either.
  const [files] = await services.db.query<{ id: string; name: string }>("SELECT id, name FROM connections WHERE team_id = $1 AND kind = 'files'", [who.teamId]);
  if (files) await accessOf(services.db, files, who.userId);

  const result = await oneAtATime(`${who.teamId}\u0000${def.table}`, () => store.use(who.teamId, async (conn) => {
    const described = await conn.runAndReadAll(
      "SELECT column_name, data_type FROM duckdb_columns() WHERE schema_name = 'main' AND table_name = $1",
      [def.table],
    );
    const types = new Map((described.getRowsJson() as [string, string][]).map(([n, t]) => [n, t]));
    const missing = [...keyNames, ...changed].filter((c) => !types.has(c));
    if (missing.length) {
      throw new UserError(`The table "${def.table}" has no column ${missing.map((m) => `"${m}"`).join(', ')}.`, 'invalid', 'data_edit.no_column', {
        p1: def.table,
        p2: missing.join(', '),
      });
    }
    // A value of another type than its column's is refused, naming the column, before anything is written.
    for (const [column, v] of [...keyNames.map((k) => [k, key[k]!] as const), ...changed.map((c) => [c, values[c]!] as const)]) {
      if (v === null) continue;
      const check = await conn.runAndReadAll(`SELECT TRY_CAST($1 AS ${types.get(column)}) IS NULL`, [String(v)]);
      // A whole-number column would round 8.5 to 9 without a word: it takes whole numbers only.
      const whole = /INT/i.test(types.get(column) ?? '') && !/^\s*[-+]?\d+\s*$/.test(String(v));
      if (whole || (check.getRowsJson()[0] as unknown[])[0] === true) {
        throw new UserError(`"${String(v).slice(0, 60)}" is not a value of "${column}" (${types.get(column)}).`, 'invalid', 'data_edit.bad_type', {
          p1: column,
          p2: types.get(column) ?? '',
          p3: String(v).slice(0, 60),
        });
      }
    }
    // Every value goes as text and becomes its column's type in DuckDB.
    const params: (string | null)[] = [];
    const param = (column: string, v: Cell) => {
      params.push(v === null ? null : String(v));
      return `CAST($${params.length} AS ${types.get(column)})`;
    };
    const where = keyNames.map((k) => `${quote(k)} IS NOT DISTINCT FROM ${param(k, key[k]!)}`).join(' AND ');
    const set = changed.map((c) => `${quote(c)} = ${param(c, values[c]!)}`).join(', ');
    try {
      await conn.run('BEGIN TRANSACTION');
      const updated = await conn.runAndReadAll(`UPDATE ${quote(def.table)} SET ${set} WHERE ${where} RETURNING 1`, params);
      let inserted = false;
      if (updated.getRowsJson().length === 0) {
        // No such row yet: it is added, with its key and the values given.
        params.length = 0;
        const columns = [...keyNames, ...changed];
        const row = columns.map((c) => param(c, keyNames.includes(c) ? key[c]! : values[c]!));
        await conn.run(`INSERT INTO ${quote(def.table)} (${columns.map(quote).join(', ')}) VALUES (${row.join(', ')})`, params);
        inserted = true;
      }
      const counted = await conn.runAndReadAll(`SELECT count(*) FROM ${quote(def.table)}`);
      await conn.run('COMMIT');
      return { inserted, rows: Number((counted.getRowsJson()[0] as unknown[])[0]) };
    } catch (err) {
      await conn.run('ROLLBACK').catch(() => undefined);
      throw err;
    }
  }));

  await services.db.query('UPDATE file_tables SET rows = $3 WHERE team_id = $1 AND name = $2', [who.teamId, def.table, result.rows]);
  // The team's files changed: what was kept of their queries is read again.
  await services.db.query("UPDATE connections SET updated_at = now() WHERE team_id = $1 AND kind = 'files'", [who.teamId]);
  await audit(services.db, {
    organizationId: who.organizationId,
    teamId: who.teamId,
    actorId: who.userId,
    action: result.inserted ? 'data.add' : 'data.edit',
    target: dashboard.name,
    details: { edit: input.edit, table: def.table, key, values },
  });
  return { table: def.table, ...result };
}
