import { randomBytes } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import { isUserError } from '../errors.js';
import { SESSION_COOKIE, type Session } from '../sessions.js';
import type { Principal } from '../auth.js';
import { log, logContext } from '../log.js';

/**
 * The web API's kit: the context types, reading a body, the guards that say who
 * may call a route, and the one answer to a failure. Handlers throw; the app's
 * error handler answers with `fail`, so a route has no try/catch of its own.
 */

export type Vars = { Variables: { parsedBody?: unknown; session?: Session } };
export type Ctx = Context<Vars>;
export type ApiApp = Hono<Vars>;

export async function body(c: Ctx): Promise<Record<string, unknown>> {
  const parsed = c.get('parsedBody');
  if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
  try {
    const value: unknown = await c.req.json();
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function str(b: Record<string, unknown>, key: string): string | undefined {
  const v = b[key];
  return typeof v === 'string' ? v : undefined;
}

/**
 * Who is calling does not fit the route: not signed in (401), in no team yet
 * (403), or showing another team than the session's (409). Thrown by the guards.
 */
export class Refusal extends Error {
  override readonly name = 'Refusal';
  constructor(
    readonly status: 401 | 403 | 409,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** The caller's session; refuses when there is none. */
export function sessionOf(c: Ctx): Session {
  const s = c.get('session');
  if (!s) throw new Refusal(401, 'Not signed in.', 'auth.required');
  return s;
}

/** The caller's session and the team they work in; refuses when they are in none. */
export function memberOf(c: Ctx): { session: Session; who: Principal } {
  const session = sessionOf(c);
  if (!session.principal) throw new Refusal(403, 'You are not a member of any team yet.', 'team.none');
  return { session, who: session.principal };
}

/** The answer to anything a handler throws: a refusal or a person's mistake as it is, anything else as a 500 with a reference. */
export function fail(c: Ctx, err: unknown) {
  if (err instanceof Refusal) return c.json({ error: err.message, ...(err.code ? { code: err.code, params: {} } : {}) }, err.status);
  if (isUserError(err)) {
    return c.json(
      { error: err.message, ...(err.code ? { code: err.code, params: err.params ?? {} } : {}) },
      err.kind === 'not_found' ? 404 : err.kind === 'forbidden' ? 403 : 400,
    );
  }
  // A reference the person can quote: the request's id, on every log line of it (and in X-Request-Id).
  // The query string is left out of the line: a share key may travel in it.
  const ref = logContext()?.requestId ?? randomBytes(4).toString('hex');
  log.error('api', `${c.req.method} ${c.req.routePath || c.req.path} failed`, err);
  return c.json({ error: `Unexpected server error (reference ${ref}).`, code: 'server.unexpected', params: { p1: ref }, request: ref }, 500);
}

export function setSessionCookie(c: Ctx, session: { token: string; expires: Date }, secure: boolean) {
  setCookie(c, SESSION_COOKIE, session.token, { httpOnly: true, sameSite: 'Lax', secure, path: '/', expires: session.expires });
}
