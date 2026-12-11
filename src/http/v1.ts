import type { Context, Hono } from 'hono';
import { authenticate, type Principal } from '../auth.js';
import { Dashboards, type FilterValues } from '../dashboards/service.js';
import { printDashboard } from '../dashboards/print.js';
import { renderStalled } from '../render.js';
import { UserError } from '../errors.js';
import { Limiter } from '../limiter.js';
import type { McpServices } from '../mcp.js';
import type { ParamDef } from '../params.js';
import { dataFileName, toCsv } from '../shared/csv.js';
import { isReservedQueryName } from '../shared/template.js';
import { Workspace } from '../workspace.js';
import { openApi } from './v1-openapi.js';

/**
 * The read API for scripts, spreadsheets and automation tools: a few routes,
 * stable, with a personal token made for it (scope "api", never an MCP one or
 * a session). Each answers as the token's person in the token's team, with the
 * same permissions and rules as the web app; rows come through the same cache,
 * up to the 5,000 a dashboard reads. Described in /api/v1/openapi.json and
 * docs/api.md.
 */

/** Calls one token's person may make in a minute. */
const CALLS = new Limiter('api-v1', 120, 60_000);
/** PDFs one person may ask for in ten minutes: each one opens a page in the server's browser. */
const PDFS = new Limiter('api-v1-pdf', 10, 10 * 60_000);

const bearer = (header: string | undefined) => /^Bearer\s+(\S+)\s*$/i.exec(header ?? '')?.[1];

/** A query's values by name, the names the API itself uses left out. */
function valuesOf(c: Context, own: readonly string[]): FilterValues {
  const out: FilterValues = {};
  const url = new URL(c.req.url);
  for (const key of new Set(url.searchParams.keys())) {
    if (own.includes(key) || isReservedQueryName(key)) continue;
    const all = url.searchParams.getAll(key);
    out[key] = all.length > 1 ? all : all[0]!;
  }
  return out;
}

/** A dataset's parameters from the query: a list takes the name repeated (?brand=A&brand=B), anything else once. */
function paramsOf(c: Context, defs: readonly ParamDef[]): Record<string, unknown> {
  const url = new URL(c.req.url);
  const out: Record<string, unknown> = {};
  for (const key of new Set(url.searchParams.keys())) {
    if (key === 'format') continue;
    const def = defs.find((d) => d.name === key);
    if (!def) throw new UserError(`The dataset has no parameter "${key}". Parameters: ${defs.map((d) => d.name).join(', ') || 'none'}.`, 'invalid', 'api.unknown_parameter', { p1: key });
    const all = url.searchParams.getAll(key);
    out[key] = def.type.endsWith('[]') ? all.filter((v) => v !== '').map((v) => (def.type === 'string[]' ? v : Number(v))) : all[0];
  }
  return out;
}

export function v1Routes(app: Hono, services: McpServices, options: { locale: string }) {
  const db = services.db;

  /** The token's person, or the answer that says the token is missing or not one for this API. */
  async function caller(c: Context): Promise<Principal | Response> {
    const token = bearer(c.req.header('authorization'));
    const who = token ? await authenticate(db, token, 'api') : null;
    if (!who) {
      return c.json({ error: 'Send a personal token made for the API (Connect › API) as Authorization: Bearer <token>.', code: 'api.token' }, 401, {
        'WWW-Authenticate': 'Bearer realm="statzy-api"',
      });
    }
    const wait = await CALLS.wait(db, `${who.userId}:${who.teamId}`);
    if (wait !== null) return c.json({ error: 'Too many calls in a minute. Wait a moment.', code: 'api.too_many' }, 429, { 'retry-after': String(wait) });
    return who;
  }

  const route = (handler: (c: Context, who: Principal) => Promise<Response>) => async (c: Context) => {
    const who = await caller(c);
    if (who instanceof Response) return who;
    return handler(c, who);
  };

  // What the API offers, for people and for tools that generate a client.
  app.get('/api/v1/openapi.json', (c) => c.json(openApi(services.publicUrl)));

  app.get(
    '/api/v1/datasets',
    route(async (c, who) => {
      const rows = await db.query<{ name: string; description: string; parameters: ParamDef[]; columns: { name: string; type: string }[]; certified: boolean }>(
        `SELECT name, description, parameters, columns, certified_at IS NOT NULL AS certified FROM datasets WHERE team_id = $1 ORDER BY name`,
        [who.teamId],
      );
      return c.json({
        datasets: rows.map((d) => ({
          name: d.name,
          description: d.description,
          certified: d.certified,
          parameters: d.parameters.map((p) => ({ name: p.name, type: p.type, ...(p.default !== undefined ? { default: p.default } : {}), ...(p.description ? { description: p.description } : {}) })),
          columns: d.columns.map((col) => ({ name: col.name, type: col.type })),
        })),
      });
    }),
  );

  app.get(
    '/api/v1/datasets/:name/rows',
    route(async (c, who) => {
      const name = c.req.param('name')!;
      const ws = new Workspace(services, who);
      const info = (await ws.datasetInfo()).get(name);
      if (!info) throw new UserError(`There is no dataset "${name}" in this team.`, 'not_found', 'dataset.not_found', { p1: name });
      const r = await ws.datasetRows(name, paramsOf(c, info.parameters), c.req.raw.signal, { source: 'api' });
      const format = c.req.query('format') ?? 'json';
      const day = new Date().toISOString().slice(0, 10);
      const truncated: Record<string, string> = r.truncated ? { 'x-truncated': '1' } : {};
      if (format === 'json') {
        return c.json({ dataset: name, columns: r.columns.map((col) => ({ name: col.name, type: col.type })), rows: r.rows, truncated: r.truncated, loaded_at: new Date(r.fetchedAt).toISOString() }, 200, truncated);
      }
      if (format === 'csv') {
        return c.body(toCsv(r.columns, r.rows, options.locale), 200, {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${dataFileName('csv', name, day)}"`,
          ...truncated,
        });
      }
      const plugin = services.serverPlugins?.format(format);
      if (!plugin) throw new UserError(`There is no format "${format}". Formats: json, csv${(services.serverPlugins?.formats ?? []).map((f) => `, ${f.id}`).join('')}.`, 'invalid', 'format.unknown', { p1: format });
      const bytes = await services.serverPlugins!.write(format, { title: name, columns: r.columns, rows: r.rows, locale: options.locale });
      return c.body(new Uint8Array(bytes), 200, { 'content-type': plugin.contentType, 'content-disposition': `attachment; filename="${dataFileName(plugin.extension, name, day)}"`, ...truncated });
    }),
  );

  app.get(
    '/api/v1/dashboards',
    route(async (c, who) => {
      const { dashboards } = await new Dashboards(services, who).list();
      return c.json({ dashboards: dashboards.map((d) => ({ name: d.name, title: d.title, published: d.published, updated_at: d.updated_at })) });
    }),
  );

  /** A dashboard's data, as its page reads it: each data source's rows, with the filters given in the query. */
  app.get(
    '/api/v1/dashboards/:name/data',
    route(async (c, who) => {
      const name = c.req.param('name')!;
      const r = await new Dashboards(services, who).data(name, undefined, valuesOf(c, ['tab']), c.req.raw.signal, { tab: c.req.query('tab') });
      return c.json({ dashboard: name, filters: r.filters, data: r.data, loaded_at: r.loaded_at });
    }),
  );

  app.get(
    '/api/v1/dashboards/:name/pdf',
    route(async (c, who) => {
      const renderer = services.renderer;
      if (!renderer || !(await renderer.available())) return c.json({ error: 'This server has no browser to print with.', code: 'pdf.unavailable' }, 503);
      const wait = await PDFS.wait(db, who.userId);
      if (wait !== null) return c.json({ error: 'Too many PDFs in a few minutes. Try again in a while.', code: 'pdf.too_many' }, 429, { 'retry-after': String(wait) });
      const name = c.req.param('name')!;
      let file: Buffer;
      try {
        file = await printDashboard(services, who, renderer, { name, version: undefined, values: valuesOf(c, ['tab']), tab: c.req.query('tab'), signal: c.req.raw.signal });
      } catch (err) {
        // Busy, or it took too long: another try may work.
        if (!renderStalled(err)) throw err;
        return c.json({ error: err.message, code: err.code, params: {} }, 503, { 'retry-after': '30' });
      }
      return c.body(new Uint8Array(file), 200, {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${dataFileName('pdf', name, new Date().toISOString().slice(0, 10))}"`,
      });
    }),
  );

  /** Reads a dashboard's data again now, skipping the kept results: what its page and the next calls show. */
  app.post(
    '/api/v1/dashboards/:name/refresh',
    route(async (c, who) => {
      const name = c.req.param('name')!;
      const r = await new Dashboards(services, who).data(name, undefined, valuesOf(c, ['tab']), c.req.raw.signal, { fresh: true, tab: c.req.query('tab') });
      const failed = Object.entries(r.data).flatMap(([source, d]) => ('error' in d ? [{ source, error: d.error }] : []));
      return c.json({ dashboard: name, loaded_at: r.loaded_at, sources: Object.keys(r.data).length, failed });
    }),
  );
}
