import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import type { ChatEvent, ModelCall } from '../src/ai/agent.js';
import { saveAiSettings } from '../src/ai/registry.js';
import { attachRun, runsHere, startRun, stopRun } from '../src/ai/runs.js';
import { claimTurn, requestStop, type RunningTurn } from '../src/turns.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Answers run apart from the request that started them: whoever comes back
 * gets the events they missed and follows the rest; nobody following for a
 * while stops it; Stop works from any page and any server process.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const notice = (code: string): ChatEvent => ({ type: 'notice', code: code as never, message: code });

describe('an answer apart from its request', () => {
  it('gives whoever comes back the events they missed, then the rest', async () => {
    let go: () => void = () => undefined;
    startRun('r1', async (emit) => {
      emit(notice('a'));
      emit(notice('b'));
      await new Promise<void>((r) => (go = r));
      emit(notice('c'));
    });
    const late: [number, string][] = [];
    let ended = false;
    attachRun('r1', 1, { event: (seq, e) => late.push([seq, (e as { code: string }).code]), end: () => (ended = true) });
    expect(late).toEqual([[2, 'b']]);
    go();
    await wait(10);
    expect(late).toEqual([
      [2, 'b'],
      [3, 'c'],
    ]);
    expect(ended).toBe(true);
    expect(runsHere('r1')).toBe(false);
    // Just after it ended, a page that comes back still sees how.
    const replay: number[] = [];
    attachRun('r1', 0, { event: (seq) => replay.push(seq), end: () => undefined });
    expect(replay).toEqual([1, 2, 3]);
  });

  it('keeps the deltas of a text as one, and gives a page that saw part of it the rest', async () => {
    let go: () => void = () => undefined;
    startRun('r-text', async (emit) => {
      emit({ type: 'block', kind: 'text' });
      emit({ type: 'text', delta: 'Hel' });
      emit({ type: 'text', delta: 'lo' });
      emit({ type: 'text', delta: ' world' });
      emit(notice('x'));
      await new Promise<void>((r) => (go = r));
    });
    const from = (after: number) => {
      const got: [number, ChatEvent][] = [];
      attachRun('r-text', after, { event: (seq, e) => got.push([seq, e]), end: () => undefined })?.();
      return got;
    };
    expect(from(0)).toEqual([
      [1, { type: 'block', kind: 'text' }],
      [4, { type: 'text', delta: 'Hello world' }],
      [5, notice('x')],
    ]);
    expect(from(2)).toEqual([
      [4, { type: 'text', delta: 'lo world' }],
      [5, notice('x')],
    ]);
    expect(from(3)).toEqual([
      [4, { type: 'text', delta: ' world' }],
      [5, notice('x')],
    ]);
    expect(from(4)).toEqual([[5, notice('x')]]);
    go();
    await wait(10);
  });

  it('stops an answer nobody follows for a while, and not one somebody came back to', async () => {
    const signals: AbortSignal[] = [];
    const work = async (_emit: unknown, signal: AbortSignal) => {
      signals.push(signal);
      await new Promise<void>((r) => signal.addEventListener('abort', () => r()));
    };
    startRun('r2', work, 40);
    await wait(80);
    expect(signals[0]!.aborted).toBe(true);

    startRun('r3', work, 40);
    const detach = attachRun('r3', 0, { event: () => undefined, end: () => undefined })!;
    await wait(80);
    expect(signals[1]!.aborted).toBe(false);
    detach();
    await wait(20);
    attachRun('r3', 0, { event: () => undefined, end: () => undefined });
    await wait(60);
    expect(signals[1]!.aborted).toBe(false);
    expect(stopRun('r3')).toBe(true);
    expect(signals[1]!.aborted).toBe(true);
  });
});

// ---------------------------------------------------------------- through the API

let world: World;
let app: Hono;
let release: () => void = () => undefined;
let block = false;

/** Answers at once, or, while block is set, waits until stopped or released. */
const model: ModelCall = async (params, on, signal) => {
  if (block) {
    await new Promise<void>((resolve, reject) => {
      release = resolve;
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
  }
  on.onBlock('text', {});
  on.onText('Done.');
  return {
    id: 'msg',
    type: 'message',
    role: 'assistant',
    model: params.model,
    content: [{ type: 'text', text: 'Done.' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 2 },
  } as unknown as BetaMessage;
};

class Browser extends TestClient {
  constructor() {
    super(() => app);
  }
}

const events = (text: string) =>
  text
    .split('\n\n')
    .map((chunk) => /^data: (.*)$/m.exec(chunk)?.[1])
    .filter((x): x is string => Boolean(x))
    .map((d) => JSON.parse(d) as { type: string; [k: string]: unknown });

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', ai: { model: () => model } }).app as unknown as Hono;
  const ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  await saveAiSettings(world.db, world.services.pool.box, { organizationId: ana.organizationId, userId: ana.userId, apiKey: 'sk-ant-test-0123456789abcdef' });
});

afterAll(async () => {
  await world?.db.close();
});

async function signIn() {
  const b = new Browser();
  expect((await b.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD })).status).toBe(200);
  expect((await b.req('POST', '/api/me/team', { team: 'demo/spain' })).status).toBe(200);
  return b;
}

describe('following and stopping an answer', () => {
  it('replays an answer that just ended to a page that comes back, numbered', async () => {
    const browser = await signIn();
    const c = (await browser.req('POST', '/api/chat', {})).json.id as string;
    const first = await browser.req('POST', `/api/chat/${c}/messages`, { text: 'Hello' });
    expect(first.text).toMatch(/^id: 1$/m);
    const all = events(first.text);
    const again = await browser.req('GET', `/api/chat/${c}/stream?after=2`);
    expect(events(again.text)).toEqual(all.slice(2));
    expect((await browser.req('GET', `/api/chat/${c}/stream`)).status).toBe(200);
  });

  it('says when no answer of the conversation runs here', async () => {
    const browser = await signIn();
    const c = (await browser.req('POST', '/api/chat', {})).json.id as string;
    expect((await browser.req('GET', `/api/chat/${c}/stream`)).json.code).toBe('chat.no_run');
  });

  it('stops a running answer from another request', async () => {
    const browser = await signIn();
    const c = (await browser.req('POST', '/api/chat', {})).json.id as string;
    block = true;
    const running = browser.req('POST', `/api/chat/${c}/messages`, { text: 'Take your time' });
    await vi.waitFor(() => expect(runsHere(c)).toBe(true));
    await wait(20);
    expect((await browser.req('POST', `/api/chat/${c}/stop`)).json).toEqual({ ok: true, stopped: true });
    const done = events((await running).text);
    expect(done.find((e) => e.type === 'notice')).toMatchObject({ code: 'stopped' });
    block = false;
    release();
  });
});

describe('a stop asked on another process', () => {
  it('reaches the process that runs the turn with its heartbeat', async () => {
    const ana = (await authenticate(world.db, world.tokens.anaSpain))!;
    const conv = (await world.db.query<{ id: string }>('SELECT id FROM conversations WHERE user_id = $1 LIMIT 1', [ana.userId]))[0]!.id;
    const onStop = vi.fn();
    const turn = (await claimTurn(world.db, { conversationId: conv, userId: ana.userId, teamId: ana.teamId }, { heartbeatMs: 20, onStop })) as RunningTurn;
    expect(await requestStop(world.db, conv)).toBe(true);
    await vi.waitFor(() => expect(onStop).toHaveBeenCalled(), { timeout: 1000 });
    await turn.release();
    expect(await requestStop(world.db, conv)).toBe(false);
  });

  it('is not carried over to the turn that takes the conversation over from a process that died', async () => {
    const ana = (await authenticate(world.db, world.tokens.anaSpain))!;
    const conv = (await world.db.query<{ id: string }>('SELECT id FROM conversations WHERE user_id = $1 LIMIT 1', [ana.userId]))[0]!.id;
    const old = (await claimTurn(world.db, { conversationId: conv, userId: ana.userId, teamId: ana.teamId })) as RunningTurn;
    expect(await requestStop(world.db, conv)).toBe(true);
    // Its process stopped before it read the stop: its heartbeat grows old.
    await world.db.query("UPDATE running_turns SET heartbeat_at = now() - interval '5 minutes' WHERE conversation_id = $1", [conv]);
    const onStop = vi.fn();
    const turn = (await claimTurn(world.db, { conversationId: conv, userId: ana.userId, teamId: ana.teamId }, { heartbeatMs: 20, onStop })) as RunningTurn;
    expect(typeof turn).toBe('object');
    await new Promise((r) => setTimeout(r, 150));
    expect(onStop).not.toHaveBeenCalled();
    await turn.release();
    await old.release();
  });
});
