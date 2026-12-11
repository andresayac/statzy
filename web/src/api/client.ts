/** How the web app calls the server: the session, the active team, errors in the person's language, downloads. */

import { t, translateError } from '../i18n';
export type { DataFormat } from '../../../src/shared/api/session';

/** Calls to the platform API. Session cookies travel automatically. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The server's error code (dashboard.stale, team.changed…), when it gave one. */
    readonly code?: string,
    readonly params?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Whether an error is the server's answer with this status (and code, if given). */
export const isApiError = (err: unknown, status: number, code?: string): err is ApiError =>
  err instanceof ApiError && err.status === status && (code === undefined || err.code === code);

/** The message of any error, or the general one when it has none (a proxy's 502 comes without words). */
/** What went wrong, to show: the error's message (already in the person's language when the server sent a code), or the fallback. */
export const errorText = (err: unknown, fallback = t('app.error')): string => (err instanceof Error && err.message.trim() ? err.message : fallback);

/*
 * The session as the app knows it. Every call names the team the window works
 * in, so a window left behind after another one switched team is told so
 * instead of mixing the two. A call the server answers as signed out means the
 * session ended: the app shows the sign-in page where the person is.
 */

let activeTeam: string | null = null;

const sessionListeners = new Set<() => void>();

const teamListeners = new Set<() => void>();

const changeListeners = new Set<(method: string, path: string) => void>();

/** The team this window works in (me.active_team), sent with every call. */
export function setActiveTeam(team: string | null) {
  activeTeam = team;
}

/** The team this window works in now: what keys of shared reads carry (queries.ts). */
export const activeTeamId = () => activeTeam;

/** Called when a call finds the session ended (401). */
export function onSessionEnded(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

/** Called when the server says another window switched the session to another team. */
export function onTeamChanged(listener: () => void): () => void {
  teamListeners.add(listener);
  return () => teamListeners.delete(listener);
}

/** Called after every call that changed something (any method but GET) and succeeded: how shared reads learn they are old. */
export function onChanged(listener: (method: string, path: string) => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

/** Tells them of a change the server made without a call of its own: the assistant editing a dashboard in a streamed answer. */
export function announceChange(method: string, path: string) {
  for (const l of [...changeListeners]) l(method, path);
}

/** Calls that work signed out, or for someone outside the team: they say nothing about the session. */
const outsideSession = (path: string) => path.startsWith('/api/auth/') || path.startsWith('/api/shared/');

/** Reading who is signed in, and switching team, are how a window learns its team: they do not name one. */
const learnsTeam = (path: string) => path === '/api/me' || path === '/api/me/team';

interface CallOptions {
  /** JSON to send, or a file sent as it is (its type in headers). */
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal | undefined;
  /** The key of an unlocked share link. */
  shareKey?: string | undefined;
  /** Sent even when the page goes away meanwhile. */
  keepalive?: boolean;
}

/** Turns a failed response into an ApiError, in the person's language, and tells the app when the session or the team changed. */
async function failure(res: Response, path: string): Promise<ApiError> {
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string; params?: Record<string, unknown> };
  if (!outsideSession(path)) {
    if (res.status === 401) for (const l of [...sessionListeners]) l();
    if (res.status === 409 && data.code === 'team.changed') for (const l of [...teamListeners]) l();
  }
  // Errors come in English with a code; people read them in their language.
  return new ApiError(res.status, translateError(data.error ?? res.statusText, data.code, data.params), data.code, data.params);
}

/** One call to the API; the response once it is known to be good. Every failure goes through failure(). */
export async function call(method: string, path: string, options: CallOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let body: BodyInit | undefined;
  if (options.body instanceof Blob) body = options.body;
  else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['content-type'] = 'application/json';
  }
  if (options.shareKey) headers['x-share-key'] = options.shareKey;
  if (activeTeam && !outsideSession(path) && !learnsTeam(path)) headers['x-team'] = activeTeam;
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers,
    ...(body === undefined ? {} : { body }),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.keepalive ? { keepalive: true } : {}),
  });
  if (!res.ok) throw await failure(res, path);
  if (method !== 'GET') announceChange(method, path);
  return res;
}

/**
 * A call whose answer is JSON. An empty answer (204, or no body) is {}; anything else that is not JSON (a proxy's page
 * in front of the server, a cut-off answer) is an error, so the page says it could not read instead of waiting on
 * fields that never come.
 */
export async function request<T>(method: string, path: string, body?: unknown, options: Omit<CallOptions, 'body'> = {}): Promise<T> {
  const res = await call(method, path, { ...options, ...(body === undefined ? {} : { body }) });
  const text = await res.text();
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(res.status, t('app.badAnswer'));
  }
}

/** A GET that may carry the key of an unlocked share link. */
export function getJson<T>(path: string, shareKey?: string, signal?: AbortSignal): Promise<T> {
  return request<T>('GET', path, undefined, { shareKey, signal });
}

/** The file name a download response suggests, else the one given. */
function fileName(res: Response, fallback: string): string {
  const header = res.headers.get('content-disposition') ?? '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (star) {
    try {
      return decodeURIComponent(star);
    } catch {
      // A malformed name: the plain one below, or the fallback.
    }
  }
  return /filename="([^"]+)"/i.exec(header)?.[1] ?? fallback;
}

/**
 * Downloads a file the API makes (a CSV, an archive): fetched like any call, so it is
 * the team the window shows (and a share link's key goes in a header, never in an
 * address), then saved from memory. A refusal comes back as an ApiError for the page
 * to show, instead of being saved as the file.
 */
export async function downloadFile(path: string, fallbackName: string, shareKey?: string): Promise<void> {
  await saveResponse(await call('GET', path, { shareKey }), fallbackName);
}

/**
 * Downloads a file too large to hold in memory (every row of a source) from a link:
 * the browser saves it as it comes. A link carries no header, so its address names
 * the team the window shows (in_team), and the server refuses it if that is no
 * longer the active team.
 */
export function streamFile(path: string): void {
  const a = document.createElement('a');
  a.href = activeTeam ? `${path}${path.includes('?') ? '&' : '?'}in_team=${encodeURIComponent(activeTeam)}` : path;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * Fetches a file the API takes a while to make (a PDF) and saves it, under the
 * name the server gives. A refusal comes back as an ApiError, so the caller can
 * do something else instead.
 */
export async function fetchFile(path: string, fallbackName: string, signal?: AbortSignal): Promise<void> {
  await saveResponse(await call('GET', path, signal ? { signal } : {}), fallbackName);
}

async function saveResponse(res: Response, fallbackName: string) {
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName(res, fallbackName);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const enc = encodeURIComponent;

export const teamPath = (team: string) => `/api/admin/teams/${team.split('/').map(enc).join('/')}`;

/** A guide file's path in a URL: each part encoded, the slashes kept. */
export const filePath = (path: string) => path.split('/').map(enc).join('/');
