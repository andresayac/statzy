import { createMcpHandler, type AuthInfo } from '@modelcontextprotocol/server';
import {
  hostHeaderValidation,
  localhostHostValidation,
  localhostOriginValidation,
  originValidation,
} from '@modelcontextprotocol/hono';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { MAX_UPLOAD_BYTES } from './files.js';
import { MAX_IMPORT_BYTES } from './imports.js';
import { MAX_GUIDE_IMPORT_BYTES } from './guides.js';
import { MAX_PAGE_UPLOAD_BYTES } from './pages.js';
import { MAX_BUNDLE_BYTES, MAX_BUNDLE_UPLOAD_BYTES } from './dashboards/bundle.js';
import { oauthRoutes } from './oauth/routes.js';
import { resourceMetadataUrl } from './oauth/server.js';
import { pageFileRoutes } from './http/pages.js';
import { authenticate, type Principal } from './auth.js';
import { apiRoutes, type ApiOptions } from './http/api.js';
import { v1Routes } from './http/v1.js';
import { fail, type Ctx } from './http/kit.js';
import { staticRoutes } from './http/static.js';
import { embedSitesByPrefix, embedSitesOf } from './shares.js';
import { unsubscribeRoutes } from './http/unsubscribe.js';
import { scimRoutes } from './http/scim.js';
import { agentRoutes } from './http/agent.js';
import { buildMcpServer, SERVER_INFO, type McpServices } from './mcp.js';
import type { Mailer } from './mail.js';
import type { PageRenderer } from './render.js';
import { metrics, partOf, renderMetrics, statusClass } from './metrics.js';
import { timingSafeEqual } from 'node:crypto';
import { log, requestIdFrom, withLogContext, type LogContext } from './log.js';
import { UserError } from './errors.js';

export interface AppOptions {
  host: string;
  allowedHosts?: string[];
  locale: string;
  /** Sends invitations and recovery links. Without it, the web app shows links to copy. */
  mailer?: Mailer | undefined;
  /** Prints dashboards as PDF for scheduled deliveries. Without it, deliveries carry no PDF. */
  pdf?: PageRenderer | undefined;
  /** Replaces the assistant's model client (tests). */
  ai?: ApiOptions['ai'];
  /** Reverse proxies in front of the platform (TRUST_PROXY). */
  trustProxy?: number | undefined;
  /** The token a scraper sends to read /metrics (METRICS_TOKEN). Without it, /metrics does not answer. */
  metricsToken?: string | undefined;
}

function bearer(header: string | undefined): string | undefined {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '');
  return m?.[1];
}

function principalOf(auth: AuthInfo | undefined): Principal {
  const principal = auth?.extra?.['principal'] as Principal | undefined;
  if (!principal) throw new Error('MCP request without an authenticated principal');
  return principal;
}

export const MCP_BODY_LIMIT = 8 * 1024 * 1024;
/** Background jobs due longer than this make the server not ready. */
const READY_JOB_WAIT_S = 600;
export const API_BODY_LIMIT = 1024 * 1024;
/** Where the web app uploads a file for the assistant, or a picture whose style a design system imitates. */
const UPLOAD_PATH = /^\/api\/chat\/[^/]+\/files$|^\/api\/admin\/orgs\/[^/]+\/design-systems\/from-image$|^\/api\/dashboards\/[^/]+\/assets$/;
/** Where a file is imported as a table. */
const IMPORT_PATH = /^\/api\/files$/;
/** Where a team lead imports a skill folder as a guide. */
const GUIDE_IMPORT_PATH = /^\/api\/admin\/teams\/[^/]+\/[^/]+\/guides\/import$/;
/** Where a page made outside the platform is uploaded: its files as base64 in JSON. */
const PAGE_UPLOAD_PATH = /^\/api\/pages$/;
/** Where a dashboard exported as files is read and imported: its zip as base64 in JSON. */
const BUNDLE_PATH = /^\/api\/bundles\/(?:plan|import)$/;
/**
 * Asked by load balancers, orchestrators and scrapers, which may name the server by its IP or an internal
 * name: they carry no cookie and change nothing (/metrics asks for its token), so no Host check stands before them.
 */
const PROBE_PATHS = new Set(['/health', '/health/ready', '/metrics']);

/** HTTP entry point: the MCP endpoint (personal tokens), the web API (sessions), the web app and the dashboard frame. */
export function createApp(input: McpServices, options: AppOptions) {
  // Teams that set no number and date format of their own read them as the installation does.
  const services: McpServices = { ...input, locale: input.locale ?? options.locale };
  const app = new Hono();
  const local = ['127.0.0.1', 'localhost', '::1'].includes(options.host);
  // Every answer is counted by part of the platform and status class; its time too, except event streams,
  // which stay open while the assistant works.
  // Each request gets an id (a proxy's, when it is trusted), sent back in X-Request-Id and carried by
  // every log line of the request (src/log.ts); an unexpected error quotes it as its reference.
  app.use('*', async (c, next) => {
    const started = performance.now();
    const requestId = requestIdFrom(c.req.header('x-request-id'), (options.trustProxy ?? 0) > 0);
    c.header('x-request-id', requestId);
    // One context for the request and its access line: the session fills in the person and team on the way.
    const ctx: LogContext = { requestId };
    await withLogContext(ctx, () => next());
    const part = partOf(c.req.path);
    metrics.httpRequests.inc({ part, status: statusClass(c.res.status) });
    const streamed = (c.res.headers.get('content-type') ?? '').startsWith('text/event-stream');
    const ms = Math.round(performance.now() - started);
    if (!streamed) metrics.httpSeconds.observe({ part }, ms / 1000);
    // One line per answer of the API and MCP, with the route as written (never the query string: a share key may be in it).
    if (part !== 'static' && !c.req.path.startsWith('/health')) {
      withLogContext(ctx, () => log.access('http', `${c.req.method} ${c.req.routePath || c.req.path} ${c.res.status}`, { ms }));
    }
  });
  // Served over https: browsers keep to https for a year, whatever a link or a typed address says.
  if (services.publicUrl.startsWith('https://')) {
    app.use('*', async (c, next) => {
      await next();
      c.header('strict-transport-security', 'max-age=31536000');
    });
  }
  // Answers of the web API hold people's data: never kept by the browser or a proxy unless an answer says otherwise.
  app.use('/api/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('cache-control')) c.header('cache-control', 'no-store');
    if (!c.res.headers.has('x-content-type-options')) c.header('x-content-type-options', 'nosniff');
  });
  // DNS rebinding protection for everything but the probes; browser Origin checks only for
  // the MCP endpoint (the dashboard frame fetches fonts with Origin: null).
  const hostCheck = options.allowedHosts ? hostHeaderValidation(options.allowedHosts) : local ? localhostHostValidation() : undefined;
  if (hostCheck) app.use('*', (c, next) => (PROBE_PATHS.has(c.req.path) ? next() : hostCheck(c, next)));
  if (options.allowedHosts) app.use('/mcp', originValidation(options.allowedHosts));
  else if (local) app.use('/mcp', localhostOriginValidation());
  // Bodies are read whole into memory: a cap keeps one request from exhausting it.
  // MCP carries whole dashboard documents; the web API only small inputs.
  const tooLarge = (max: string) => (c: Context) =>
    c.json({ error: `The request is too large (at most ${max}).`, code: 'request.too_large', params: { p1: max } }, 413);
  app.use('/mcp', bodyLimit({ maxSize: MCP_BODY_LIMIT, onError: tooLarge('8 MB') }));
  // A file for the assistant (a report to rebuild) is larger than other bodies of the web API.
  const uploadLimit = bodyLimit({ maxSize: MAX_UPLOAD_BYTES, onError: tooLarge('10 MB') });
  const apiLimit = bodyLimit({ maxSize: API_BODY_LIMIT, onError: tooLarge('1 MB') });
  // A file imported as a table can be larger still.
  const importLimit = bodyLimit({ maxSize: MAX_IMPORT_BYTES, onError: tooLarge('25 MB') });
  // A skill folder comes as JSON text: up to a guide's 4,000,000 characters.
  const guideImportLimit = bodyLimit({ maxSize: MAX_GUIDE_IMPORT_BYTES, onError: tooLarge('8 MB') });
  // A page's files come as base64 in JSON: 10 MB of files, and room around them.
  const pageUploadLimit = bodyLimit({ maxSize: MAX_PAGE_UPLOAD_BYTES, onError: tooLarge('10 MB') });
  // A dashboard as files: a page, its images and its text.
  const bundleLimit = bodyLimit({ maxSize: MAX_BUNDLE_UPLOAD_BYTES, onError: tooLarge(`${MAX_BUNDLE_BYTES / 1024 / 1024} MB`) });
  app.use('/api/*', (c, next) => {
    if (c.req.method !== 'POST') return apiLimit(c, next);
    if (UPLOAD_PATH.test(c.req.path)) return uploadLimit(c, next);
    if (IMPORT_PATH.test(c.req.path)) return importLimit(c, next);
    if (GUIDE_IMPORT_PATH.test(c.req.path)) return guideImportLimit(c, next);
    if (PAGE_UPLOAD_PATH.test(c.req.path)) return pageUploadLimit(c, next);
    if (BUNDLE_PATH.test(c.req.path)) return bundleLimit(c, next);
    return apiLimit(c, next);
  });
  // Answers of the web API are compressed (data and CSV downloads shrink several
  // times); the assistant's event stream is left alone so it keeps flowing.
  app.use('/api/*', compress({ contentTypeFilter: /^(application\/json|text\/csv)/ }));
  const mcp = createMcpHandler((ctx) => buildMcpServer(services, principalOf(ctx.authInfo)), {
    onerror: (err) => log.error('mcp', 'request failed', err),
  });

  // Healthy means the platform's own database answers too, within two seconds. Which version runs is
  // not said to whoever asks (a known version points at its known flaws): /metrics and MCP say it.
  app.get('/health', async (c) => {
    const db = await Promise.race([
      services.db.query('SELECT 1').then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000).unref()),
    ]);
    return c.json({ ok: db, database: db }, db ? 200 : 503, { 'cache-control': 'no-store' });
  });

  // Ready to serve: the database answers, and background jobs are not piling up (the oldest due one waits under ten minutes).
  app.get('/health/ready', async (c) => {
    const checked = await Promise.race([
      services.db
        .query<{ wait: number | null }>("SELECT extract(epoch FROM now() - min(run_after))::float AS wait FROM jobs WHERE state = 'queued' AND run_after <= now()")
        .then(
          (rows) => ({ database: true, jobsWaitSeconds: Math.round(Number(rows[0]?.wait ?? 0)) }),
          () => ({ database: false, jobsWaitSeconds: 0 }),
        ),
      new Promise<{ database: boolean; jobsWaitSeconds: number }>((resolve) => setTimeout(() => resolve({ database: false, jobsWaitSeconds: 0 }), 2_000).unref()),
    ]);
    const jobs = checked.jobsWaitSeconds < READY_JOB_WAIT_S;
    const ok = checked.database && jobs;
    return c.json({ ok, database: checked.database, jobs, jobs_wait_seconds: checked.jobsWaitSeconds }, ok ? 200 : 503, { 'cache-control': 'no-store' });
  });

  // What the server counts, for a scraper with the metrics token; without one set, as if it did not exist.
  app.get('/metrics', async (c) => {
    const expected = options.metricsToken;
    const given = bearer(c.req.header('authorization'));
    if (!expected) return c.notFound();
    const same = given !== undefined && given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!same) return c.text('Unauthorized', 401, { 'WWW-Authenticate': 'Bearer realm="metrics"' });
    const count = async (sql: string) =>
      Promise.race([
        services.db.query<{ n: number }>(sql).then(
          (r) => r[0]?.n ?? 0,
          () => -1,
        ),
        new Promise<number>((resolve) => setTimeout(() => resolve(-1), 2_000).unref()),
      ]);
    const sessions = await count('SELECT count(*)::int AS n FROM sessions WHERE expires_at > now()');
    const turns = await count(`SELECT count(*)::int AS n FROM running_turns WHERE heartbeat_at > now() - interval '2 minutes'`);
    const body = renderMetrics([
      { name: 'platform_info', help: 'The platform and its version.', value: 1, labels: { version: SERVER_INFO.version } },
      { name: 'platform_database_up', help: "1 when the platform's own database answered within two seconds.", value: sessions >= 0 ? 1 : 0 },
      { name: 'platform_sessions_active', help: 'Web sessions open now.', value: Math.max(sessions, 0) },
      { name: 'platform_assistant_turns_running', help: 'Answers of the assistant being written now, on every process.', value: Math.max(turns, 0) },
      { name: 'process_uptime_seconds', help: 'Seconds since this process started.', value: Math.round(process.uptime()) },
      { name: 'process_resident_memory_bytes', help: 'Memory this process holds.', value: process.memoryUsage().rss },
    ]);
    return c.body(body, 200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' });
  });

  // OAuth for the MCP endpoint: each person connects their AI client to their own account (oauth/server.ts).
  oauthRoutes(app as unknown as Hono, services.db, services.publicUrl, { trustProxy: options.trustProxy });

  app.all('/mcp', async (c) => {
    const token = bearer(c.req.header('authorization'));
    const principal = token ? await authenticate(services.db, token) : null;
    if (!token || !principal) {
      return c.json(
        { error: 'invalid_token', error_description: 'Missing, revoked, expired or unknown token. Connect with OAuth, or send a personal token.' },
        401,
        // Where a client learns how to get a token (RFC 9728): the person signs in and allows it.
        { 'WWW-Authenticate': `Bearer realm="statzy", resource_metadata="${resourceMetadataUrl(services.publicUrl)}"` },
      );
    }
    const authInfo: AuthInfo = { token, clientId: principal.userId, scopes: [principal.role], extra: { principal } };
    return mcp.fetch(c.req.raw, { authInfo });
  });

  // The read API for scripts and spreadsheets: a token made for it, never a session.
  v1Routes(app, services, { locale: options.locale });
  apiRoutes(app, services, { publicUrl: services.publicUrl, locale: options.locale, mailer: options.mailer, pdf: options.pdf, ai: options.ai, trustProxy: options.trustProxy });
  // Whatever a route of the web API throws gets its usual answer: a person's mistake its own message and
  // code, anything else an unexpected error with a reference; never Hono's plain-text page.
  // Elsewhere, an unexpected error is logged with the request's id before its plain answer.
  app.onError((err, c) => {
    if (c.req.path.startsWith('/api/')) return fail(c as unknown as Ctx, err);
    if (!(err instanceof UserError)) log.error('http', `${c.req.method} ${c.req.routePath || c.req.path} failed`, err);
    return c.text('Internal Server Error', 500);
  });
  // The link in delivery emails to stop receiving them: no session, its own page.
  unsubscribeRoutes(app, services);
  // Organizations' directories (SCIM 2.0), each with its organization's token.
  scimRoutes(app, services.db, services.publicUrl);
  // Database agents in other networks, each with its own token, asking for the queries they run.
  agentRoutes(app, services.db, services.pool.relay);
  // Share links embedded in other sites: the sites their pages, and the frames in them, may be shown in.
  // Files of pages made outside the platform, each in a sandbox of its own (before the web app's catch-all).
  pageFileRoutes(app, services.db, services.pool.box, services.publicUrl);
  staticRoutes(
    app,
    services.plugins,
    {
      ofLink: (token) => embedSitesOf(services.db, token),
      ofPrefix: (prefix) => embedSitesByPrefix(services.db, prefix),
    },
    services.publicUrl,
  );

  return { app, close: () => mcp.close() };
}
