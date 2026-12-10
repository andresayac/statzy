import { Limiter } from '../../limiter.js';
import { printDashboard } from '../../dashboards/print.js';
import { editDashboardData } from '../../data-edits.js';
import { body, type ApiApp } from '../kit.js';
import { dataFileName } from '../csv.js';
import type { RouteContext } from './context.js';

/** PDFs one person may print in ten minutes: each one opens a page in the server's browser. */
const PDF_PRINTS = new Limiter('pdf-print', 10, 10 * 60_000);

/** A dashboard's data: figures, downloads, the PDF, detail lists and edits to the data. */
export function dashboardDataRoutes(app: ApiApp, k: RouteContext) {
  const { services, db, withTeam, versionOf, dataQuery, dataResponse } = k;

  app.get('/api/dashboards/:name/data', async (c) => {
    const ctx = withTeam(c);
    const q = dataQuery(c);
    return c.json(await ctx.dashboards.data(c.req.param('name'), q.kind, q.values, c.req.raw.signal, { fresh: q.fresh, tab: q.tab }));
  });

  /** One data source as CSV, with the current filters. */
  app.get('/api/dashboards/:name/csv/:source', async (c) => {
    const ctx = withTeam(c);
    const q = dataQuery(c);
    const name = c.req.param('name');
    const r = await ctx.dashboards.sourceRows(name, q.kind, q.values, c.req.param('source'), c.req.raw.signal);
    const { locale } = await ctx.dashboards.regionOf({});
    return await dataResponse(c, { name: [name, r.label], title: r.label, columns: r.columns, rows: r.rows, truncated: r.truncated, locale });
  });

  /**
   * The dashboard as a PDF, as the person sees it (version, filters, tab), drawn
   * by the server's browser. Without one (PDF_BROWSER=off, or it does not start)
   * the answer is 503 with pdf.unavailable, and the web app prints the page
   * itself instead.
   */
  app.get('/api/dashboards/:name/pdf', async (c) => {
    const ctx = withTeam(c);
    const q = dataQuery(c);
    const renderer = services.renderer;
    if (!renderer || !(await renderer.available())) return c.json({ error: 'This server has no browser to print with.', code: 'pdf.unavailable' }, 503);
    const who = ctx.session.principal!;
    if (!(await PDF_PRINTS.take(db, who.userId))) return c.json({ error: 'Too many PDFs in a few minutes. Try again in a while.', code: 'pdf.too_many' }, 429);
    const name = c.req.param('name');
    const file = await printDashboard(services, who, renderer, { name, version: q.kind, values: q.values, tab: q.tab, signal: c.req.raw.signal });
    const day = new Date().toISOString().slice(0, 10);
    return c.body(new Uint8Array(file), 200, {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${dataFileName('pdf', name, day)}"`,
      'cache-control': 'no-store',
    });
  });

  /** The rows behind a figure (a detail list), as JSON or CSV. */
  app.get('/api/dashboards/:name/drill/:drill', async (c) => {
    const ctx = withTeam(c);
    const q = dataQuery(c);
    const r = await ctx.dashboards.drill(c.req.param('name'), q.kind, q.values, c.req.param('drill'), q.inputs, c.req.raw.signal);
    return c.json({
      label: r.label,
      columns: r.columns.map(({ name, type }) => ({ name, type, title: r.headers[name] ?? name })),
      rows: r.rows,
      truncated: r.truncated,
    });
  });

  /**
   * Changes a row of a table of the team's files that the dashboard lets people change ("edits"): from a
   * pt-table with edit="name". Its key names the row, which is added when it does not exist yet.
   */
  app.post('/api/dashboards/:name/edits/:edit', async (c) => {
    const ctx = withTeam(c);
    const b = await body(c);
    const version = typeof b['version'] === 'number' ? b['version'] : versionOf(typeof b['version'] === 'string' ? b['version'] : undefined);
    return c.json(
      await editDashboardData(services, ctx.session.principal!, {
        dashboard: c.req.param('name'),
        ...(version !== undefined ? { version } : {}),
        edit: c.req.param('edit'),
        key: b['key'],
        values: b['values'],
      }),
    );
  });

  app.get('/api/dashboards/:name/drill/:drill/csv', async (c) => {
    const ctx = withTeam(c);
    const q = dataQuery(c);
    const name = c.req.param('name');
    const r = await ctx.dashboards.drill(name, q.kind, q.values, c.req.param('drill'), q.inputs, c.req.raw.signal, { limit: 5_000 });
    const columns = r.columns.map((col) => ({ name: r.headers[col.name] ?? col.name, type: col.type }));
    const { locale } = await ctx.dashboards.regionOf({});
    return await dataResponse(c, { name: [name, r.label], title: r.label, columns, rows: r.rows, truncated: r.truncated, locale });
  });
}
