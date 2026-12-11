import { Limiter } from '../../limiter.js';
import { printDashboard } from '../../dashboards/print.js';
import { renderStalled } from '../../render.js';
import { editDashboardData } from '../../data-edits.js';
import { body, memberOf, type ApiApp } from '../kit.js';
import { CSV_START, csvLine, dataFileName } from '../../shared/csv.js';
import { audit } from '../../audit.js';
import { listEvents, spanOf } from '../../team-events.js';
import type { Ctx } from '../kit.js';
import type { RouteContext } from './context.js';

/** PDFs one person may print in ten minutes: each one opens a page in the server's browser. */
const PDF_PRINTS = new Limiter('pdf-print', 10, 10 * 60_000);

/** Whole exports one person may start in ten minutes, and how many this server writes at once: each holds a query and its rows. */
const EXPORTS = new Limiter('data-export', 10, 10 * 60_000);
const EXPORTS_AT_ONCE = 2;
let exporting = 0;

/** A dashboard's data: figures, downloads, the PDF, detail lists and edits to the data. */
export function dashboardDataRoutes(app: ApiApp, k: RouteContext) {
  const { services, db, withTeam, versionOf, dataQuery, dataResponse, drillPage } = k;

  app.get('/api/dashboards/:name/data', async (c) => {
    const ctx = withTeam(c);
    const q = dataQuery(c);
    const result = await ctx.dashboards.data(c.req.param('name'), q.kind, q.values, c.req.raw.signal, { fresh: q.fresh, tab: q.tab });
    // The team's calendar for the days the page shows, for the time charts that mark it: to members only, never
    // through a share link, an embed or a delivery, since its notes are the team's own.
    const events = (await listEvents(db, memberOf(c).who.teamId, spanOf(result.filters))).map(({ day, end_day, label, kind }) => ({ day, end_day, label, kind }));
    return c.json(events.length ? { ...result, events } : result);
  });

  /**
   * One data source as CSV, with the current filters: what the page read (up to 5,000 rows, from the cache), or with
   * ?all=1 every row, written as it arrives (up to 1,000,000 and the connection's own limit), in the activity log.
   */
  app.get('/api/dashboards/:name/csv/:source', async (c) => {
    const ctx = withTeam(c);
    const q = dataQuery(c);
    const name = c.req.param('name');
    if (c.req.query('all') === '1') return exportAll(c, ctx, name, c.req.param('source'), q);
    const r = await ctx.dashboards.sourceRows(name, q.kind, q.values, c.req.param('source'), c.req.raw.signal);
    const { locale } = await ctx.dashboards.regionOf({});
    return await dataResponse(c, { name: [name, r.label], title: r.label, columns: r.columns, rows: r.rows, truncated: r.truncated, locale });
  });

  /** A data source's every row as CSV, written as the rows arrive. */
  async function exportAll(c: Ctx, ctx: ReturnType<typeof withTeam>, name: string, source: string, q: ReturnType<typeof dataQuery>): Promise<Response> {
    const who = ctx.session.principal!;
    const exp = await ctx.dashboards.exportSource(name, q.kind, q.values, source, c.req.raw.signal);
    if (exporting >= EXPORTS_AT_ONCE) return c.json({ error: 'Other exports are being written now. Try again in a minute.', code: 'export.busy' }, 429, { 'retry-after': '60' });
    const wait = await EXPORTS.wait(db, who.userId);
    if (wait !== null) return c.json({ error: 'Too many exports in a few minutes. Try again in a while.', code: 'export.too_many' }, 429, { 'retry-after': String(wait) });
    const { locale } = await ctx.dashboards.regionOf({});
    const line = csvLine(locale);
    const encoder = new TextEncoder();
    // The file stops when the person leaves (the download is cancelled) or the connection's limits stop it.
    const stop = new AbortController();
    c.req.raw.signal.addEventListener('abort', () => stop.abort(), { once: true });
    let out!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        out = controller;
      },
      cancel: () => stop.abort(),
    });
    let headed = false;
    const head = (names: string[]) => {
      if (headed) return;
      headed = true;
      out.enqueue(encoder.encode(`${CSV_START}${line(names)}\r\n`));
    };
    let ready!: () => void;
    const started = new Promise<void>((resolve) => (ready = resolve));
    exporting += 1;
    const finished = exp
      .run(
        {
          columns: (columns) => {
            head(columns.map((col) => col.name));
            ready();
          },
          row: (values) => out.enqueue(encoder.encode(`${line(values)}\r\n`)),
        },
        stop.signal,
      )
      .then(
        async (r) => {
          head([]);
          // Cut at the limit: the file says so on its last line, as a row of one cell.
          if (r.truncated) out.enqueue(encoder.encode(`${line([`Only the first ${r.rows} rows: the data has more.`])}\r\n`));
          // In the activity log before the file ends: whoever has the whole file finds it there (audit() never throws).
          await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'dashboard.export', target: name, details: { source, rows: r.rows, truncated: r.truncated } });
          out.close();
          return r;
        },
        (err: unknown) => {
          if (headed) out.error(err);
          throw err;
        },
      )
      .finally(() => {
        exporting -= 1;
      });
    finished.catch(() => undefined);
    // A query that fails before its first row is answered as an error; once the file has started, it stops where it is.
    await Promise.race([started, finished]);
    const day = new Date().toISOString().slice(0, 10);
    return new Response(body, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${dataFileName('csv', name, exp.label, 'all-rows', day)}"`,
        'cache-control': 'no-store',
      },
    });
  }

  /**
   * The dashboard as a PDF, as the person sees it (version, filters, tab), drawn
   * by the server's browser. Without one (PDF_BROWSER=off, or it does not start)
   * the answer is 503 with pdf.unavailable, and the web app prints the page
   * itself instead; so too while it is busy drawing others (render.busy) or
   * when the drawing takes too long (render.timeout).
   */
  app.get('/api/dashboards/:name/pdf', async (c) => {
    const ctx = withTeam(c);
    const q = dataQuery(c);
    const renderer = services.renderer;
    if (!renderer || !(await renderer.available())) return c.json({ error: 'This server has no browser to print with.', code: 'pdf.unavailable' }, 503);
    const who = ctx.session.principal!;
    const wait = await PDF_PRINTS.wait(db, who.userId);
    if (wait !== null) return c.json({ error: 'Too many PDFs in a few minutes. Try again in a while.', code: 'pdf.too_many' }, 429, { 'retry-after': String(wait) });
    const name = c.req.param('name');
    let file: Buffer;
    try {
      file = await printDashboard(services, who, renderer, { name, version: q.kind, values: q.values, tab: q.tab, signal: c.req.raw.signal });
    } catch (err) {
      if (!renderStalled(err)) throw err;
      return c.json({ error: err.message, code: err.code, params: {} }, 503, { 'retry-after': '30' });
    }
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
    return c.json(drillPage(c, r));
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
    const r = await ctx.dashboards.drill(name, q.kind, q.values, c.req.param('drill'), q.inputs, c.req.raw.signal);
    const columns = r.columns.map((col) => ({ name: r.headers[col.name] ?? col.name, type: col.type }));
    const { locale } = await ctx.dashboards.regionOf({});
    return await dataResponse(c, { name: [name, r.label], title: r.label, columns, rows: r.rows, truncated: r.truncated, locale });
  });
}
