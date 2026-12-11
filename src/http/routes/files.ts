import { audit } from '../../audit.js';
import { checkTableUnused } from '../../catalog.js';
import { UserError } from '../../errors.js';
import {
  columnNames,
  deleteImport,
  importTable,
  listImports,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  MAX_TABLES_PER_TEAM,
} from '../../imports.js';
import type { McpServices } from '../../mcp.js';
import { loadSample } from '../../sample.js';
import { readTableApart } from '../../file-reader.js';
import { clearSource, fileSources, hasSource, importFromAddress, refreshSource, updateSource } from '../../file-sources.js';
import { Limiter } from '../../limiter.js';
import { languageOf } from '../../shared/languages.js';
import { memberOf, type ApiApp } from '../kit.js';

/** Files read from an address (an import, or Refresh now) one person may ask for in ten minutes: each can be 25 MB. */
const FETCHES = new Limiter('file-fetch', 20, 10 * 60_000);

/**
 * Files as data: the active team's imported tables. Editors and team leads
 * import, replace and delete them, from a file or from an address read again
 * on a schedule; everyone in the team sees the list.
 */
export function filesRoutes(app: ApiApp, services: McpServices) {
  const db = services.db;

  const store = () => {
    if (!services.files) throw new UserError('Imported files are not available on this installation.', 'invalid', 'import.unavailable');
    return services.files;
  };

  app.get('/api/files', async (c) => {
    const ctx = memberOf(c);
    const rows = await db.query<{ name: string }>("SELECT name FROM connections WHERE team_id = $1 AND kind = 'files'", [ctx.who.teamId]);
    const sources = await fileSources(db, ctx.who.teamId);
    return c.json({
      available: Boolean(services.files),
      connection: rows[0]?.name ?? null,
      tables: (await listImports(db, ctx.who.teamId)).map((t) => ({ ...t, source: sources.get(t.name) ?? null })),
      can_import: ctx.who.role !== 'viewer',
      limits: { bytes: MAX_IMPORT_BYTES, rows: MAX_IMPORT_ROWS, columns: MAX_IMPORT_COLUMNS, tables: MAX_TABLES_PER_TEAM },
    });
  });

  const tooMany = { error: 'Too many files read from addresses in a few minutes. Try again in a while.', code: 'file_source.too_many' };
  const editor = (c: Parameters<typeof memberOf>[0]) => {
    const who = memberOf(c).who;
    if (who.role === 'viewer') throw new UserError('Viewers cannot import files. Ask an editor or a team lead.', 'forbidden', 'import.viewer');
    return who;
  };

  /** Imports the file at an address as a table, read again every so often: { url, table, replace, every_minutes }. */
  app.post('/api/files/url', async (c) => {
    const who = editor(c);
    const body = (await c.req.json().catch(() => ({}))) as { url?: unknown; table?: unknown; replace?: unknown; every_minutes?: unknown };
    if (!(await FETCHES.take(db, who.userId))) return c.json(tooMany, 429);
    const saved = await importFromAddress(
      { ...services, files: store() },
      who,
      { url: body.url, table: typeof body.table === 'string' ? body.table.trim() : '', replace: body.replace === true, every_minutes: body.every_minutes },
      c.req.raw.signal,
    );
    await audit(db, {
      organizationId: who.organizationId,
      teamId: who.teamId,
      actorId: who.userId,
      action: 'file.import',
      target: saved.name,
      details: { file: saved.file_name, host: saved.source.host, every_minutes: saved.source.every_minutes, rows: saved.rows, columns: saved.columns.length },
    });
    return c.json(saved);
  });

  /** Reads a table's address again now. */
  app.post('/api/files/:table/refresh', async (c) => {
    const who = editor(c);
    const table = c.req.param('table');
    if (!(await hasSource(db, who.teamId, table))) throw new UserError(`"${table}" is not read from an address.`, 'not_found', 'file_source.none', { p1: table });
    if (!(await FETCHES.take(db, who.userId))) return c.json(tooMany, 429);
    const r = await refreshSource({ ...services, files: store() }, who.teamId, table, { by: who, signal: c.req.raw.signal });
    await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'file.refresh', target: table, details: { ok: !r.error, rows: r.imported?.rows ?? null } });
    // The error itself, in the person's language; the source keeps it too.
    if (r.error) throw r.error;
    return c.json({ source: r.source, imported: r.imported });
  });

  /** How often a table is read from its address, and whether it is paused: { every_minutes?, paused? }. */
  app.put('/api/files/:table/source', async (c) => {
    const who = editor(c);
    const table = c.req.param('table');
    const body = (await c.req.json().catch(() => ({}))) as { every_minutes?: unknown; paused?: unknown };
    const source = await updateSource(db, who.teamId, table, body);
    await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'file.source', target: table, details: { every_minutes: source.every_minutes, paused: source.paused } });
    return c.json(source);
  });

  /** Stops reading a table from its address; the table stays as it is. */
  app.delete('/api/files/:table/source', async (c) => {
    const who = editor(c);
    const table = c.req.param('table');
    if (!(await hasSource(db, who.teamId, table))) throw new UserError(`"${table}" is not read from an address.`, 'not_found', 'file_source.none', { p1: table });
    await clearSource(db, who.teamId, table);
    await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'file.source', target: table, details: { stopped: true } });
    return c.json({ ok: true });
  });

  /** Imports a file as a table. The body is the file; ?name= its file name, ?table= the table, ?replace=1 to replace one. */
  app.post('/api/files', async (c) => {
    const ctx = memberOf(c);
    const who = ctx.who;
    if (who.role === 'viewer') throw new UserError('Viewers cannot import files. Ask an editor or a team lead.', 'forbidden', 'import.viewer');
    const fileName = (c.req.query('name') ?? 'file').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200) || 'file';
    const table = (c.req.query('table') ?? '').trim() || columnNames([fileName.replace(/\.[^.]+$/, '')])[0]!;
    // Read in a worker thread: a large file or workbook never holds the server's other requests.
    const read = await readTableApart(fileName, new Uint8Array(await c.req.arrayBuffer()), c.req.raw.signal);
    const saved = await importTable(db, store(), services.pool, who, {
      table,
      fileName,
      ...read,
      replace: c.req.query('replace') === '1',
    });
    // A file replaced a table read from an address: it is not read from there any more, or the next refresh would undo the upload.
    await clearSource(db, who.teamId, saved.name);
    await audit(db, {
      organizationId: who.organizationId,
      teamId: who.teamId,
      actorId: who.userId,
      action: 'file.import',
      target: saved.name,
      details: { file: fileName, rows: saved.rows, columns: saved.columns.length },
    });
    return c.json(saved);
  });

  /** Sample data, its datasets and a dashboard on them: to try the platform without a database. */
  app.post('/api/files/sample', async (c) => {
    const ctx = memberOf(c);
    store();
    // The dashboard's words in the language of the person who loads it.
    const body = (await c.req.json().catch(() => ({}))) as { language?: unknown };
    const result = await loadSample(services, ctx.who, new Date(), languageOf(typeof body.language === 'string' ? body.language : null));
    await audit(db, { organizationId: ctx.who.organizationId, teamId: ctx.who.teamId, actorId: ctx.who.userId, action: 'file.sample', target: result.dashboard });
    return c.json(result);
  });

  app.delete('/api/files/:table', async (c) => {
    const ctx = memberOf(c);
    const who = ctx.who;
    const table = c.req.param('table');
    if (who.role === 'viewer') throw new UserError('Viewers cannot delete imported files.', 'forbidden', 'import.viewer');
    // Datasets that read the table would stop working: they go first.
    await checkTableUnused(db, who.teamId, table);
    await deleteImport(db, store(), who, table);
    await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'file.delete', target: table });
    return c.json({ ok: true });
  });
}
