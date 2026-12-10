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

interface Run {
  events: ChatEvent[];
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
    run.events.push(e);
    for (const l of run.listeners) l.event(run.events.length, e);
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
  for (let i = Math.max(0, after); i < run.events.length; i++) listener.event(i + 1, run.events[i]!);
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
