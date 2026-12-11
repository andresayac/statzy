import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

/**
 * The server's log: one line per event, readable text by default, or one JSON
 * object per line with LOG_FORMAT=json (for a collector). LOG_LEVEL hides the
 * levels below it (debug, info, warn, error; info by default). Each line of a
 * request carries its id (and the person's and team's ids when known), set
 * once by the app's first middleware, so code down the line needs no new
 * arguments. Fields never carry SQL, rows, typed text or secrets: callers pass
 * ids, counts and codes.
 */

export type Level = 'debug' | 'info' | 'warn' | 'error';
const RANK: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogContext {
  requestId: string;
  userId?: string;
  teamId?: string;
}

const context = new AsyncLocalStorage<LogContext>();

/** Runs fn with a request's context: every log line inside carries it. */
export function withLogContext<T>(ctx: LogContext, fn: () => T): T {
  return context.run(ctx, fn);
}

/** The request being answered, if any; the person and team are added once known. */
export function logContext(): LogContext | undefined {
  return context.getStore();
}

/** A request id: one the proxy sent when it is a plain token, or a new one. */
export function requestIdFrom(given: string | undefined, trusted: boolean): string {
  if (trusted && given && /^[A-Za-z0-9._:-]{8,64}$/.test(given)) return given;
  return randomBytes(8).toString('hex');
}

/** LOG_FORMAT and LOG_LEVEL as an environment sets them; what is not set, or not known, is left out. */
export function logSettingsFrom(env: NodeJS.ProcessEnv): Partial<{ format: 'text' | 'json'; level: Level }> {
  const format = env['LOG_FORMAT'];
  const level = env['LOG_LEVEL'] as Level | undefined;
  return { ...(format === 'json' || format === 'text' ? { format } : {}), ...(level && RANK[level] ? { level } : {}) };
}

const settings: { format: 'text' | 'json'; level: Level } = { format: 'text', level: 'info', ...logSettingsFrom(process.env) };

/** Changes where and how the log writes (tests, and the start-up from the configuration). */
export function configureLog(next: Partial<{ format: 'text' | 'json'; level: Level }>): void {
  if (next.format) settings.format = next.format;
  if (next.level && RANK[next.level]) settings.level = next.level;
}

/** What went wrong, as one line of text: an error's message, or the value itself. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorFields(err: unknown): Record<string, unknown> {
  if (err instanceof Error) return { error: err.message, ...(err.stack ? { stack: err.stack.split('\n').slice(1, 6).map((l) => l.trim()) } : {}) };
  return err === undefined ? {} : { error: String(err) };
}

function write(level: Level, scope: string, message: string, fields: Record<string, unknown> = {}): void {
  if (RANK[level] < RANK[settings.level]) return;
  const ctx = context.getStore();
  const all = { ...(ctx ? { request: ctx.requestId, ...(ctx.userId ? { user: ctx.userId } : {}), ...(ctx.teamId ? { team: ctx.teamId } : {}) } : {}), ...fields };
  const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  if (settings.format === 'json') {
    out(JSON.stringify({ time: new Date().toISOString(), level, scope, message, ...all }));
    return;
  }
  const { stack, ...shown } = all as Record<string, unknown> & { stack?: string[] };
  const tail = Object.entries(shown)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' ');
  out(`[${scope}] ${message}${tail ? ` (${tail})` : ''}${stack ? `\n    ${stack.join('\n    ')}` : ''}`);
}

/** An answered request: kept at info for a collector (LOG_FORMAT=json), at debug in the readable log. */
function access(scope: string, message: string, fields?: Record<string, unknown>): void {
  write(settings.format === 'json' ? 'info' : 'debug', scope, message, fields);
}

export const log = {
  access,
  debug: (scope: string, message: string, fields?: Record<string, unknown>) => write('debug', scope, message, fields),
  info: (scope: string, message: string, fields?: Record<string, unknown>) => write('info', scope, message, fields),
  warn: (scope: string, message: string, fields?: Record<string, unknown>) => write('warn', scope, message, fields),
  error: (scope: string, message: string, err?: unknown, fields?: Record<string, unknown>) => write('error', scope, message, { ...fields, ...errorFields(err) }),
};
