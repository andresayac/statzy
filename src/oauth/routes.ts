import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Db } from '../db.js';
import { clientAddress, Limiter } from '../limiter.js';
import { log } from '../log.js';
import { authorizationServerMetadata, authorizeRequest, OAuthError, protectedResourceMetadata, registerClient, revokeToken, token } from './server.js';

/**
 * Registrations from one address in an hour. A hosted client (an assistant on the web) registers and refreshes for
 * everyone who connects through it from a few addresses of its own: enough for a whole organization connecting on
 * the same day, not for someone filling the table.
 */
const REGISTRATIONS = new Limiter('oauth-register', 100, 3_600_000);
/** Authorization requests (a person's browser) and token calls (a client, for all its people) from one address in ten minutes. */
const AUTHORIZATIONS = new Limiter('oauth-authorize', 60, 10 * 60_000);
const TOKENS = new Limiter('oauth-token', 600, 10 * 60_000);

/** The bodies these endpoints take are a few fields. */
const BODY_LIMIT = 16 * 1024;

/** Discovery and the token endpoints are read from other sites' pages too (a browser-based client): no cookie is sent or read. */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, mcp-protocol-version',
  'access-control-max-age': '600',
};
const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' };

/** The address of the connection, as @hono/node-server hands it over. */
function socketAddress(env: unknown): string | undefined {
  type Bindings = { incoming?: { socket?: { remoteAddress?: string } } };
  const e = env as (Bindings & { server?: Bindings }) | undefined;
  return (e?.incoming ?? e?.server?.incoming)?.socket?.remoteAddress;
}

/** A form (as OAuth sends it) or JSON, as plain fields. */
async function fields(c: Context): Promise<Record<string, string | undefined>> {
  const type = c.req.header('content-type') ?? '';
  try {
    if (type.includes('application/json')) {
      const body = (await c.req.json()) as Record<string, unknown>;
      return Object.fromEntries(Object.entries(body).filter((e): e is [string, string] => typeof e[1] === 'string'));
    }
    const body = await c.req.parseBody();
    return Object.fromEntries(Object.entries(body).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}

const oauthError = (c: Context, err: unknown) => {
  if (err instanceof OAuthError) return c.json({ error: err.code, error_description: err.description }, err.status as 400, { ...CORS, ...NO_STORE });
  log.error('oauth', 'An OAuth request failed', err);
  return c.json({ error: 'server_error', error_description: 'Something went wrong. Try again.' }, 500, { ...CORS, ...NO_STORE });
};

/**
 * OAuth for the MCP endpoint: discovery, client registration, the authorization endpoint (which hands the person to
 * the web app's consent page), the token endpoint and revocation. See server.ts.
 */
export function oauthRoutes(app: Hono, db: Db, publicUrl: string, options: { trustProxy?: number | undefined } = {}) {
  const addressOf = (c: Context) => clientAddress(socketAddress(c.env), c.req.header('x-forwarded-for'), options.trustProxy ?? 0) ?? 'unknown';
  const braked = async (c: Context, limiter: Limiter) => {
    const wait = await limiter.wait(db, addressOf(c));
    return wait === null ? null : c.json({ error: 'slow_down', error_description: 'Too many requests. Try again in a while.' }, 429, { ...CORS, ...NO_STORE, 'retry-after': String(wait) });
  };

  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/oauth/register', '/oauth/token', '/oauth/revoke']) {
    app.options(path, (c) => c.body(null, 204, CORS));
  }
  app.use('/oauth/*', bodyLimit({ maxSize: BODY_LIMIT, onError: (c) => c.json({ error: 'invalid_request', error_description: 'The request is too large.' }, 413, CORS) }));

  // Where an MCP client learns who authorizes access to the endpoint (RFC 9728), at the root and after the endpoint's path.
  const resource = (c: Context) => c.json(protectedResourceMetadata(publicUrl), 200, { ...CORS, 'cache-control': 'public, max-age=3600' });
  app.get('/.well-known/oauth-protected-resource', resource);
  app.get('/.well-known/oauth-protected-resource/mcp', resource);
  app.get('/.well-known/oauth-authorization-server', (c) => c.json(authorizationServerMetadata(publicUrl), 200, { ...CORS, 'cache-control': 'public, max-age=3600' }));

  app.post('/oauth/register', async (c) => {
    const slow = await braked(c, REGISTRATIONS);
    if (slow) return slow;
    try {
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new OAuthError('invalid_client_metadata', 'Send the client metadata as a JSON object.');
      return c.json(await registerClient(db, body), 201, { ...CORS, ...NO_STORE });
    } catch (err) {
      return oauthError(c, err);
    }
  });

  // The person answers on the web app's own page, signed in as usual: this only checks the request and keeps it.
  app.get('/oauth/authorize', async (c) => {
    const slow = await braked(c, AUTHORIZATIONS);
    if (slow) return slow;
    const query = Object.fromEntries(new URL(c.req.url).searchParams);
    const r = await authorizeRequest(db, publicUrl, query);
    if (r.kind === 'error') return c.text(r.message, 400, { ...NO_STORE, 'content-type': 'text/plain; charset=utf-8' });
    if (r.kind === 'redirect') return c.redirect(r.url, 302);
    return c.redirect(`/oauth/consent?request=${encodeURIComponent(r.id)}`, 302);
  });

  app.post('/oauth/token', async (c) => {
    const slow = await braked(c, TOKENS);
    if (slow) return slow;
    try {
      return c.json(await token(db, publicUrl, await fields(c)), 200, { ...CORS, ...NO_STORE });
    } catch (err) {
      return oauthError(c, err);
    }
  });

  app.post('/oauth/revoke', async (c) => {
    const slow = await braked(c, TOKENS);
    if (slow) return slow;
    try {
      await revokeToken(db, await fields(c));
      return c.body(null, 200, { ...CORS, ...NO_STORE });
    } catch (err) {
      return oauthError(c, err);
    }
  });
}
