import type { ChatEvent } from './agent.js';
import { log } from '../log.js';

/**
 * Answers running in this server process, apart from the request that started
 * them: a reload, a closed tab or a sleeping laptop no longer stops an answer.
 * Each keeps its events in order; whoever comes back gets those after the last
 * one they saw and then follows it. An answer nobody follows for ORPHAN_MS is
 * stopped, so a page closed for good does not keep spending.
 */

/** How long an answer runs with nobody following it before it is stopped. */
export const ORPHAN_MS = 3 * 60_000;
/** A finished answer is kept this long, so a page that comes back just after sees how it ended. */
const KEEP_MS = 60_000;

export interface RunListener {
  /** One event; seq counts from 1, in the order they came. */
  event(seq: number, e: ChatEvent): void;
  /** The answer ended: no more events. */
  end(): void;
}

/**
 * An event as kept for replay. Text and progress deltas of one block are kept
 * as one, with the length of each part, so a page that saw some of them gets
 * the rest of the text; seq is the number of its last part.
 */
interface Kept {
  e: ChatEvent;
  seq: number;
  parts?: number[];
}

const isDelta = (e: ChatEvent): e is Extract<ChatEvent, { type: 'text' | 'progress' }> => e.type === 'text' || e.type === 'progress';

interface Run {
  events: Kept[];
  /** Events so far: the seq of the last one. */
  count: number;
  listeners: Set<RunListener>;
  controller: AbortController;
  finished: boolean;
  orphan: NodeJS.Timeout | null;
  /** Starts counting down when nobody follows it. */
  arm: () => void;
}

const runs = new Map<string, Run>();

/** Starts an answer in a conversation; its events go to whoever follows it. */
export function startRun(
  conversationId: string,
  work: (emit: (e: ChatEvent) => void, signal: AbortSignal) => Promise<void>,
  orphanMs: number = ORPHAN_MS,
): void {
  const run: Run = {
    events: [],
    count: 0,
    listeners: new Set(),
    controller: new AbortController(),
    finished: false,
    orphan: null,
    arm: () => {
      if (run.orphan || run.finished || run.listeners.size) return;
      run.orphan = setTimeout(() => run.controller.abort(), orphanMs);
      run.orphan.unref();
    },
  };
  runs.set(conversationId, run);
  const emit = (e: ChatEvent) => {
    run.count += 1;
    const last = run.events.at(-1);
    if (isDelta(e) && last && last.e.type === e.type && isDelta(last.e)) {
      last.e = { type: e.type, delta: last.e.delta + e.delta };
      last.parts!.push(e.delta.length);
      last.seq = run.count;
    } else {
      run.events.push({ e, seq: run.count, ...(isDelta(e) ? { parts: [e.delta.length] } : {}) });
    }
    for (const l of run.listeners) l.event(run.count, e);
  };
  void work(emit, run.controller.signal)
    .catch((err: unknown) => log.error('chat', 'an answer failed', err))
    .finally(() => {
      run.finished = true;
      if (run.orphan) clearTimeout(run.orphan);
      for (const l of run.listeners) l.end();
      run.listeners.clear();
      setTimeout(() => {
        if (runs.get(conversationId) === run) runs.delete(conversationId);
      }, KEEP_MS).unref();
    });
  // Nobody follows it yet: the request that started it attaches at once.
  run.arm();
}

/**
 * Follows the answer of a conversation running here: the events after `after`
 * at once, then each new one. Null when no answer of it runs in this process.
 * The function returned stops following; the answer goes on.
 */
export function attachRun(conversationId: string, after: number, listener: RunListener): (() => void) | null {
  const run = runs.get(conversationId);
  if (!run) return null;
  for (const k of run.events) {
    if (k.seq <= after) continue;
    const first = k.seq - (k.parts?.length ?? 1) + 1;
    if (k.parts && isDelta(k.e) && first <= after) {
      // Some of its parts were seen: the rest of the text.
      const seen = k.parts.slice(0, after - first + 1).reduce((a, b) => a + b, 0);
      listener.event(k.seq, { type: k.e.type, delta: k.e.delta.slice(seen) });
    } else {
      listener.event(k.seq, k.e);
    }
  }
  if (run.finished) {
    listener.end();
    return () => undefined;
  }
  run.listeners.add(listener);
  if (run.orphan) {
    clearTimeout(run.orphan);
    run.orphan = null;
  }
  return () => {
    run.listeners.delete(listener);
    run.arm();
  };
}

/** Stops the answer of a conversation running here; false when there is none. */
export function stopRun(conversationId: string): boolean {
  const run = runs.get(conversationId);
  if (!run || run.finished) return false;
  run.controller.abort();
  return true;
}

/** An answer of the conversation runs in this process. */
export function runsHere(conversationId: string): boolean {
  const run = runs.get(conversationId);
  return Boolean(run && !run.finished);
}

/** An answer of the conversation runs here, or ended here a moment ago: its events can be followed or replayed. */
export function runKnown(conversationId: string): boolean {
  return runs.has(conversationId);
}
