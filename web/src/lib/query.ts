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
  /**
   * The request on its way, shared by everyone asking: with the generation it was asked in, and the way to stop it
   * when a newer one replaces it.
   */
  running: { promise: Promise<void>; generation: number; controller: AbortController } | null;
  /**
   * Bumped when what the server holds may have moved past what a request on its way will bring (invalidated, read
   * again on purpose, or set from an answer): an answer asked in an older generation is not kept.
   */
  generation: number;
  fn: ((signal: AbortSignal) => Promise<unknown>) | null;
  listeners: Set<() => void>;
  /** Bumped on every change: what useSyncExternalStore compares. */
  version: number;
}

let entries = new Map<string, Entry>();
/** Bumped when everything is forgotten: what is shown then subscribes to the new entries and reads them again. */
let epoch = 0;
const id = (key: QueryKey) => JSON.stringify(key);

function entryOf(key: string): Entry {
  let e = entries.get(key);
  if (!e) {
    e = { data: undefined, error: '', at: 0, running: null, generation: 0, fn: null, listeners: new Set(), version: 0 };
    entries.set(key, e);
  }
  return e;
}

function notify(e: Entry) {
  e.version++;
  for (const l of [...e.listeners]) l();
}

/**
 * Reads a key from the server, once however many ask at the same time. A request asked before the key changed
 * generation is not shared: a new one is asked (the old one stopped), and what the old one brings is thrown away.
 */
function fetchEntry(key: string): Promise<void> {
  const e = entryOf(key);
  if (e.running?.generation === e.generation) return e.running.promise;
  e.running?.controller.abort();
  const fn = e.fn;
  if (!fn) {
    e.running = null;
    return Promise.resolve();
  }
  const controller = new AbortController();
  const generation = e.generation;
  const settle = (keep: () => void): Promise<void> | undefined => {
    // A newer request took its place: whoever waits on this one waits on that one.
    if (e.running?.promise !== promise) return e.running?.promise;
    e.running = null;
    if (generation !== e.generation) {
      // The key changed while it was on its way (set from an answer, or invalidated with nobody showing it): what it
      // brings may be older than that, so it is not kept; read again if it is shown.
      if (!e.at && e.listeners.size) return fetchEntry(key);
      notify(e);
      return undefined;
    }
    keep();
    notify(e);
    return undefined;
  };
  const promise: Promise<void> = fn(controller.signal).then(
    (data) =>
      settle(() => {
        e.data = data;
        e.error = '';
        e.at = Date.now();
      }),
    (err: unknown) =>
      settle(() => {
        e.error = errorText(err);
      }),
  );
  e.running = { promise, generation, controller };
  notify(e);
  return promise;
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
    e.generation++;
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
  e.error = '';
  // A read on its way was asked before this answer: it may bring what the change replaced, so it is not kept. It may
  // also bring other changes (it was asked for a reason): what was set is shown, and read again once it is back.
  e.at = e.running ? 0 : Date.now();
  e.generation++;
  notify(e);
}

/**
 * Forgets everything: when the session ends (signing out, or a 401), and when the person or the active team changes.
 * What is shown at that moment is told, so it moves to the new entries (and reads them again if it is still shown)
 * instead of listening to entries nobody fills any more; requests on their way are stopped.
 */
export function clearQueries() {
  const old = entries;
  entries = new Map();
  epoch++;
  for (const e of old.values()) {
    e.running?.controller.abort();
    notify(e);
  }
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

  // The cache's epoch is part of what it subscribes to and reads: when everything is forgotten, it moves to the new entry.
  const era = epoch;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!k) return () => undefined;
      const e = entryOf(k);
      e.listeners.add(listener);
      return () => e.listeners.delete(listener);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [k, era],
  );
  const snapshot = useCallback(() => (k ? `${epoch}:${entryOf(k).version}` : String(epoch)), [k]);
  useSyncExternalStore(subscribe, snapshot, snapshot);

  useEffect(() => {
    if (!k) return;
    const e = entryOf(k);
    e.fn = (signal) => latest.current(signal);
    if (!e.at || Date.now() - e.at > staleMs) void fetchEntry(k);
  }, [k, staleMs, era]);

  const reload = useCallback(async () => {
    if (!k) return;
    const e = entryOf(k);
    e.fn = (signal) => latest.current(signal);
    e.at = 0;
    // Read again on purpose: a request asked before this click does not answer it.
    e.generation++;
    await fetchEntry(k);
  }, [k]);

  const e = k ? entries.get(k) : undefined;
  return {
    data: e?.data as T | undefined,
    error: e?.error ?? '',
    loading: Boolean(k) && e?.data === undefined && !e?.error,
    refreshing: Boolean(e?.running) && e?.data !== undefined,
    reload,
  };
}
