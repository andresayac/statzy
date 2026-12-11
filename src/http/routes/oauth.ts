import type { McpServices } from '../../mcp.js';
import { connectedApps, decide, disconnectApp, requestView } from '../../oauth/server.js';
import { body, sessionOf, type ApiApp } from '../kit.js';

/**
 * The web app's side of OAuth for the MCP endpoint: the consent page reads a request and answers it, as the person
 * signed in; Security lists the applications they connected and ends one.
 */
export function oauthApiRoutes(app: ApiApp, services: McpServices) {
  const db = services.db;
  const gone = { error: 'This request to connect expired or was answered already. Start connecting again from the application.', code: 'oauth.request_gone', params: {} };

  app.get('/api/oauth/requests/:id', async (c) => {
    const session = sessionOf(c);
    const view = await requestView(db, c.req.param('id'), session.userId);
    return view ? c.json(view) : c.json(gone, 404);
  });

  /** { allow: true, team: 'org/team' } or { allow: false }: where the browser goes next, back to the application. */
  app.post('/api/oauth/requests/:id', async (c) => {
    const session = sessionOf(c);
    const b = await body(c);
    const answer = await decide(db, c.req.param('id'), session.userId, { allow: b['allow'] === true, team: typeof b['team'] === 'string' ? b['team'] : undefined }, services.publicUrl);
    return answer ? c.json(answer) : c.json(gone, 404);
  });

  app.get('/api/me/connected-apps', async (c) => {
    const session = sessionOf(c);
    return c.json({ apps: await connectedApps(db, session.userId) });
  });

  app.delete('/api/me/connected-apps/:id', async (c) => {
    const session = sessionOf(c);
    const done = await disconnectApp(db, session.userId, c.req.param('id'));
    return done ? c.json({ ok: true }) : c.json({ error: 'There is no such connected application.', code: 'oauth.not_found', params: {} }, 404);
  });
}
