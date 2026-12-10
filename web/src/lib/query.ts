import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { errorText, onChanged } from '../api/client';

/**
 * What the server says, kept once for the whole app: each read has a key
 * (['chatStatus', team], ['dashboards', team, 'mine']), the same key asked by
 * several parts of the page goes to the server once, and a change made through
 * the API invalidates the keys it touches, so every part showing them reads
 * them again. No dependency: a map, its listeners and useSyncExternalStore.
 */

export type QueryKey = readonly (string | number | null | undefined)[];

interface Entry {
  data: unknown;
  error: string;
  /** When its data arrived (ms); 0: never, or marked stale. */
  at: number;
  /** The request on its way, shared by everyone asking. */
  promise: Promise<void> | null;
  fn: ((signal: AbortSignal) => Promise<unknown>) | null;
  listeners: Set<() => void>;
  /** Bumped on every change: what useSyncExternalStore compares. */
  version: number;
}

const entries = new Map<string, Entry>();
const id = (key: QueryKey) => JSON.stringify(key);

function entryOf(key: string): Entry {
  let e = entries.get(key);
  if (!e) {
    e = { data: undefined, error: '', at: 0, promise: null, fn: null, listeners: new Set(), version: 0 };
    entries.set(key, e);
  }
  return e;
}

function notify(e: Entry) {
  e.version++;
  for (const l of [...e.listeners]) l();
}

/** Reads a key from the server, once however many ask at the same time. */
function fetchEntry(key: string): Promise<void> {
  const e = entryOf(key);
  if (e.promise) return e.promise;
  const fn = e.fn;
  if (!fn) return Promise.resolve();
  const controller = new AbortController();
  e.promise = fn(controller.signal).then(
    (data) => {
      e.data = data;
      e.error = '';
      e.at = Date.now();
      e.promise = null;
      notify(e);
    },
    (err: unknown) => {
      e.error = errorText(err);
      e.promise = null;
      notify(e);
    },
  );
  notify(e);
  return e.promise;
}

/** Whether a key starts with a prefix: ['dashboards', team] covers ['dashboards', team, 'mine']. */
const under = (key: string, prefix: QueryKey) => {
  const k = JSON.parse(key) as unknown[];
  return prefix.every((p, i) => k[i] === p);
};

/** Reads again the keys under a prefix that someone shows now; the others are read when next shown. */
export function invalidate(prefix: QueryKey) {
  for (const [key, e] of entries) {
    if (!under(key, prefix)) continue;
    e.at = 0;
    if (e.listeners.size) void fetchEntry(key);
  }
}

/**
 * Which keys a change made through the API makes old: a successful call (not
 * a GET) whose path matches reads them again. Declared next to the reads
 * (queries.ts), so the pages that change things need not know who shows them.
 */
const rules: { path: RegExp; keys: QueryKey[] }[] = [];

export function invalidateOn(path: RegExp, ...keys: QueryKey[]) {
  rules.push({ path, keys });
}

onChanged((_method, path) => {
  for (const rule of rules) if (rule.path.test(path)) for (const key of rule.keys) invalidate(key);
});

/** Changes what a key holds without asking the server (an answer that already says it); undefined leaves it as it is. */
export function setQueryData<T>(key: QueryKey, update: (old: T | undefined) => T | undefined) {
  const e = entryOf(id(key));
  const next = update(e.data as T | undefined);
  if (next === undefined) return;
  e.data = next;
  e.at = Date.now();
  notify(e);
}

/** Forgets everything: when the session ends (signing out, or a 401), and when the person or the active team changes. */
export function clearQueries() {
  entries.clear();
}

export interface Query<T> {
  data: T | undefined;
  error: string;
  /** Nothing to show yet. */
  loading: boolean;
  /** Reading again with something on screen. */
  refreshing: boolean;
  reload: () => Promise<void>;
}

/**
 * A read of the server under a key. A null key waits (what it needs is not
 * known yet). It is read when first shown, when stale (older than staleMs) as it
 * is shown again, and when invalidated while shown.
 */
export function useQuery<T>(key: QueryKey | null, fn: (signal: AbortSignal) => Promise<T>, o: { staleMs?: number } = {}): Query<T> {
  const k = key ? id(key) : null;
  const latest = useRef(fn);
  latest.current = fn;
  const staleMs = o.staleMs ?? 30_000;

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!k) return () => undefined;
      const e = entryOf(k);
      e.listeners.add(listener);
      return () => e.listeners.delete(listener);
    },
    [k],
  );
  const snapshot = useCallback(() => (k ? entryOf(k).version : -1), [k]);
  useSyncExternalStore(subscribe, snapshot, snapshot);

  useEffect(() => {
    if (!k) return;
    const e = entryOf(k);
    e.fn = (signal) => latest.current(signal);
    if (!e.at || Date.now() - e.at > staleMs) void fetchEntry(k);
  }, [k, staleMs]);

  const reload = useCallback(async () => {
    if (!k) return;
    const e = entryOf(k);
    e.fn = (signal) => latest.current(signal);
    e.at = 0;
    await fetchEntry(k);
  }, [k]);

  const e = k ? entries.get(k) : undefined;
  return {
    data: e?.data as T | undefined,
    error: e?.error ?? '',
    loading: Boolean(k) && e?.data === undefined && !e?.error,
    refreshing: Boolean(e?.promise) && e?.data !== undefined,
    reload,
  };
}
