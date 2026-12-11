import type { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { readSession, SESSION_COOKIE } from '../sessions.js';
import { SAML_ACS_PATH } from '../saml.js';
import type { McpServices } from '../mcp.js';
import { adminContext } from './routes/admin/context.js';
import { installationAdminRoutes } from './routes/admin/installation.js';
import { organizationAdminRoutes } from './routes/admin/organization.js';
import { assistantAdminRoutes } from './routes/admin/assistant.js';
import { teamAdminRoutes } from './routes/admin/team.js';
import { dataAdminRoutes } from './routes/admin/data.js';
import { chatRoutes } from './routes/chat.js';
import { eventRoutes } from './routes/events.js';
import { bundleRoutes } from './routes/bundles.js';
import { metricRoutes } from './routes/metrics.js';
import { oauthApiRoutes } from './routes/oauth.js';
import { filesRoutes } from './routes/files.js';
import type { ApiApp } from './kit.js';
import { logContext } from '../log.js';
import { routeContext, type ApiOptions } from './routes/context.js';
import { authRoutes } from './routes/auth.js';
import { accountRoutes } from './routes/account.js';
import { commentRoutes } from './routes/comments.js';
import { dashboardRoutes } from './routes/dashboards.js';
import { dashboardDataRoutes } from './routes/dashboard-data.js';
import { sharingRoutes } from './routes/sharing.js';
import { scheduleRoutes } from './routes/schedules.js';
import { datasetRoutes } from './routes/datasets.js';
import { viewRoutes } from './routes/views.js';

/**
 * Routes that do not act on the active team, so a window showing another team may call them: of /api/me, the
 * person's own (who they are, their language, two-step sign-in, sessions, password, switching team). Their
 * applications and deliveries are the active team's, so those are checked.
 */
const TEAM_FREE_PATH = /^\/api\/(auth|shared|invitations|setup|admin)(\/|$)|^\/api\/me(\/(language|two-factor|sessions|password|team)(\/|$)|$)/;

export type { ApiOptions };

/** JSON API used by the web app. Every call is scoped to the session's active team; each resource's routes are in routes/. */
export function apiRoutes(root: Hono, services: McpServices, options: ApiOptions) {
  const app = root as unknown as ApiApp;
  const db = services.db;
  const allowedOrigins = new Set([new URL(options.publicUrl).origin]);

  // Cross-site requests cannot change anything: state-changing calls must come from our own pages.
  // A SAML provider posts its answer from its own site: that answer only waits for the browser that started the sign-in.
  app.use('/api/*', async (c, next) => {
    // The read API answers a token, never a session: a browser does not send a token by itself, so no other site
    // can act with one (http/v1.ts).
    if (c.req.path === '/api/v1' || c.req.path.startsWith('/api/v1/')) return next();
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.path !== SAML_ACS_PATH) {
      const origin = c.req.header('origin');
      const own = new URL(c.req.url).origin;
      if (!origin || (origin !== own && !allowedOrigins.has(origin))) {
        return c.json({ error: 'Cross-site request refused.', code: 'request.cross_site', params: {} }, 403);
      }
      // A body that says it is JSON and is not is refused, instead of being read as
      // empty: a cut-off request must not turn settings off or clear them.
      if ((c.req.header('content-type') ?? '').includes('application/json')) {
        const text = await c.req.text();
        if (text.trim()) {
          // Parsed once here: body() and the admin audit read it from the context instead of parsing it again.
          try {
            c.set('parsedBody', JSON.parse(text) as unknown);
          } catch {
            return c.json({ error: 'The request body is not valid JSON.', code: 'request.bad_json' }, 400);
          }
        }
      }
    }
    const token = getCookie(c, SESSION_COOKIE);
    const session = token && token.length <= 100 ? await readSession(db, token) : null;
    if (session) {
      c.set('session', session);
      // The log lines of this request say whose it is.
      const ctx = logContext();
      if (ctx) {
        ctx.userId = session.userId;
        if (session.principal) ctx.teamId = session.principal.teamId;
      }
    }
    // The active team lives on the session, shared by every window of the browser.
    // A window that still shows another team says which one it means; it is told
    // instead of acting on a team it is not showing. A file the browser downloads
    // from a link (every row of a source, saved as it comes) cannot carry a header:
    // its address says the team instead (in_team), on a read only.
    const shown = c.req.header('x-team') ?? (c.req.method === 'GET' ? c.req.query('in_team') : undefined);
    if (shown && session && !TEAM_FREE_PATH.test(c.req.path)) {
      const active = session.principal ? `${session.principal.organizationSlug}/${session.principal.teamSlug}` : '';
      if (shown !== active) {
        return c.json({ error: 'Your active team changed in another window. The page reloads with that team.', code: 'team.changed' }, 409);
      }
    }
    await next();
  });

  const k = routeContext(services, options);
  authRoutes(app, k);
  accountRoutes(app, k);
  commentRoutes(app, k);
  dashboardRoutes(app, k);
  dashboardDataRoutes(app, k);
  sharingRoutes(app, k);
  scheduleRoutes(app, k);
  datasetRoutes(app, k);
  viewRoutes(app, k);

  // Administration: installation admins manage organizations and people, organization admins their teams,
  // team leads their team. Anything a person cannot manage answers 404, so it does not reveal what exists.
  const admin = adminContext(services, {
    publicUrl: options.publicUrl,
    locale: options.locale,
    mailer: options.mailer,
    checkAiKey: options.ai?.checkKey,
    checkOpenAiKey: options.ai?.checkOpenAiKey,
    model: options.ai?.model,
  });
  installationAdminRoutes(app, admin);
  organizationAdminRoutes(app, admin);
  assistantAdminRoutes(app, admin);
  teamAdminRoutes(app, admin);
  dataAdminRoutes(app, admin);
  chatRoutes(app, services, { ...options.ai, mailer: options.mailer, pdf: options.pdf });
  filesRoutes(app, services);
  eventRoutes(app, services);
  bundleRoutes(app, services);
  metricRoutes(app, services);
  oauthApiRoutes(app, services);
}
