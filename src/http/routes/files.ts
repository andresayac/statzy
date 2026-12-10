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
import { languageOf } from '../../shared/languages.js';
import { memberOf, type ApiApp } from '../kit.js';

/**
 * Files as data: the active team's imported tables. Editors and team leads
 * import, replace and delete them; everyone in the team sees the list.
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
    return c.json({
      available: Boolean(services.files),
      connection: rows[0]?.name ?? null,
      tables: await listImports(db, ctx.who.teamId),
      can_import: ctx.who.role !== 'viewer',
      limits: { bytes: MAX_IMPORT_BYTES, rows: MAX_IMPORT_ROWS, columns: MAX_IMPORT_COLUMNS, tables: MAX_TABLES_PER_TEAM },
    });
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
