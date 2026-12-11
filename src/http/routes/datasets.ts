import { z } from 'zod';
import { datasetUsage } from '../../catalog.js';
import { UserError } from '../../errors.js';
import { ParamDefSchema, ParamValue } from '../../params.js';
import { MAX_COLUMN_NOTE, Workspace } from '../../workspace.js';
import type { Principal } from '../../auth.js';
import { body, memberOf, type ApiApp, type Ctx } from '../kit.js';
import type { RouteContext } from './context.js';

/** Rows a query tried in the web app shows at most: enough to judge it, not a download. */
export const PREVIEW_ROWS = 200;

const SQL = z.string().trim().min(1, 'Write a query.').max(200_000);
const CONNECTION = z.string().max(200).optional();

const PreviewSchema = z.object({
  connection: CONNECTION,
  sql: SQL,
  params: z.record(z.string(), ParamValue).optional(),
  max_rows: z.number().int().min(1).max(PREVIEW_ROWS).optional(),
});

const FreshnessSchema = z.object({ freshness: z.object({ column: z.string().max(200), within_hours: z.number().int() }).nullable() });

/** Notes on a dataset's columns: by column name, a text or null to take it away; and suggestions to drop. */
const NotesSchema = z.object({
  notes: z.record(z.string().max(200), z.string().max(MAX_COLUMN_NOTE).nullable()).refine((r) => Object.keys(r).length <= 500, 'At most 500 columns.'),
  dismiss: z.array(z.string().max(200)).max(500).optional(),
});

const SaveSchema = z.object({
  description: z.string().max(4000).optional(),
  connection: CONNECTION,
  sql: SQL,
  parameters: z.array(ParamDefSchema).max(30).optional(),
  /** Only a new dataset: a name the team already has is refused (the "New dataset" form). */
  create: z.boolean().optional(),
});

/** A request that does not have the shape asked for, said in words: which field, and what is wrong with it. */
function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const where = issue?.path.join('.') || 'request';
  throw new UserError(`${where}: ${issue?.message ?? 'invalid'}`, 'invalid', 'request.invalid', { p1: where, p2: issue?.message ?? '' });
}

/** Someone who may write datasets: an editor or a lead of the team. */
function editor(c: Ctx): Principal {
  const { who } = memberOf(c);
  if (who.role === 'viewer') {
    throw new UserError('Your role in this team is viewer: you can read datasets but not try or change their queries. Ask your team lead for the editor role.', 'forbidden', 'dataset.viewer');
  }
  return who;
}

/**
 * The team's datasets in the web app: everyone in the team reads them; editors
 * and leads write and fix them by hand, as the assistant does with its tools
 * (the same checks, limits and versions), with a preview of the first rows.
 */
export function datasetRoutes(app: ApiApp, k: RouteContext) {
  const { services, db } = k;

  /**
   * Where the team's data comes from, for everyone in the team to read: the
   * connections they may query and the datasets, certified first. Editors and
   * leads change datasets here; connections stay in the team's settings, for its leads.
   */
  app.get('/api/data', async (c) => {
    const { who } = memberOf(c);
    const ws = new Workspace(services, who);
    const info = await ws.info();
    const { datasets } = await ws.listDatasets();
    return c.json({
      connections: info.connections.map((x) => ({ name: x.name, kind: x.kind, databases: x.databases })),
      datasets,
      can_manage: who.role === 'lead',
      can_edit: who.role !== 'viewer',
      team: info.team.id,
    });
  });

  /** One dataset in full, with the dashboards that read it: what a new version reaches. */
  app.get('/api/datasets/:name', async (c) => {
    const { who } = memberOf(c);
    const name = c.req.param('name');
    const detail = await new Workspace(services, who).datasetDetail(name);
    return c.json({ ...detail, used_by: await datasetUsage(db, who.teamId, name), can_edit: who.role !== 'viewer' });
  });

  /**
   * What the dataset's columns mean: notes written or accepted here (null takes one away), and suggestions of the
   * assistant dismissed. For those who may change datasets.
   */
  app.put('/api/datasets/:name/notes', async (c) => {
    const who = editor(c);
    const input = parsed(NotesSchema, await body(c));
    return c.json(await new Workspace(services, who).noteColumns(c.req.param('name'), { notes: input.notes, ...(input.dismiss ? { dismiss: input.dismiss } : {}) }));
  });

  /** How fresh its data must be: the column that dates its rows and within how many hours; null stops checking. */
  app.put('/api/datasets/:name/freshness', async (c) => {
    const who = editor(c);
    const input = parsed(FreshnessSchema, await body(c));
    return c.json(await new Workspace(services, who).setFreshness(c.req.param('name'), input.freshness, c.req.raw.signal));
  });

  /** Checks it now, as the hourly check does. */
  app.post('/api/datasets/:name/freshness/check', async (c) => {
    const who = editor(c);
    return c.json({ freshness: await new Workspace(services, who).checkFreshness(c.req.param('name'), c.req.raw.signal) });
  });

  /** Checks its columns now, as the daily check does: the ones it gives against the ones saved with it. */
  app.post('/api/datasets/:name/schema/check', async (c) => {
    const who = editor(c);
    return c.json({ schema: await new Workspace(services, who).checkSchema(c.req.param('name'), c.req.raw.signal, { asked: true }) });
  });

  /** Tries a query as the assistant's run_query does: its first rows, how long it took, or the error as it came. */
  app.post('/api/datasets/preview', async (c) => {
    const who = editor(c);
    const input = parsed(PreviewSchema, await body(c));
    const out = await new Workspace(services, who).runQuery(
      { ...(input.connection ? { connection: input.connection } : {}), sql: input.sql, ...(input.params ? { params: input.params } : {}), max_rows: input.max_rows ?? 100 },
      c.req.raw.signal,
      'web',
    );
    return c.json(out);
  });

  /**
   * Saves a dataset as the assistant's save_dataset does: the query runs once to
   * check it, a new query is a new version, a certified one loses its
   * certification, and the answer names the published dashboards still on an earlier version.
   */
  app.put('/api/datasets/:name', async (c) => {
    const who = editor(c);
    const input = parsed(SaveSchema, await body(c));
    const saved = await new Workspace(services, who).saveDataset(
      {
        name: c.req.param('name'),
        sql: input.sql,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.connection ? { connection: input.connection } : {}),
        ...(input.parameters ? { parameters: input.parameters } : {}),
        ...(input.create ? { create: true } : {}),
      },
      c.req.raw.signal,
      'web',
    );
    return c.json(saved);
  });
}
