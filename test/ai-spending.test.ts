import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { createApp } from '../src/app.js';
import { addOrganizationAdmin } from '../src/access.js';
import { authenticate, type Principal } from '../src/auth.js';
import { runTurn, type ChatEvent, type ModelCall } from '../src/ai/agent.js';
import { Conversations } from '../src/ai/conversations.js';
import { saveAiSettings } from '../src/ai/registry.js';
import { conversationUsage, organizationSpending, recordUsage } from '../src/ai/settings.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * What the assistant costs: each call recorded with its model, task, time and
 * request size; what a conversation has cost and how full it is; and an
 * organization's month by day, team, person, model and task.
 */

let world: World;
let app: Hono;
let ana: Principal;
let eva: Principal;

/** One answer of text, with the usage the API would report. */
const scripted: ModelCall = async (params, on) => {
  on.onBlock('text', {});
  on.onText('Done.');
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: params.model,
    content: [{ type: 'text', text: 'Done.' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 1200, output_tokens: 100, cache_read_input_tokens: 3000, cache_creation_input_tokens: 800 },
  } as unknown as BetaMessage;
};

class Browser extends TestClient {
  constructor() {
    super(() => app);
  }
}

async function signIn(email: string) {
  const b = new Browser();
  expect((await b.req('POST', '/api/auth/login', { email, password: PASSWORD })).status).toBe(200);
  return b;
}

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', ai: { model: () => scripted } }).app as unknown as Hono;
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  eva = (await authenticate(world.db, world.tokens.evaColombia))!;
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
  await saveAiSettings(world.db, world.services.pool.box, { organizationId: ana.organizationId, userId: ana.userId, apiKey: 'sk-ant-test-0123456789abcdef', model: 'claude-opus-5-5' });
});

afterAll(async () => {
  await world?.db.close();
});

const cost = (usd: number) => ({ input: 1000, output: 100, cacheRead: 500, cacheWrite: 0, usd });

describe('a turn that breaks on the platform’s side', () => {
  it('is recorded as the error the person saw, and leaves no tools open', async () => {
    class Broken extends Conversations {
      override async messages(): Promise<never> {
        throw new Error('history unreadable');
      }
    }
    const conversations = new Broken(world.db, ana);
    const conv = await conversations.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' });
    let opened = 0;
    let closed = 0;
    const toolBox = async () => {
      opened++;
      return { tools: [], call: async () => ({ text: '', isError: false }), close: async () => void closed++ };
    };
    await expect(
      runTurn({ services: world.services, who: ana, conversations, model: scripted, retryDelay: () => 0, toolBox }, { conversation: conv, text: 'Hello' }, () => undefined, new AbortController().signal),
    ).rejects.toThrow('history unreadable');
    expect(closed).toBe(opened);
    const turns = await world.db.query<{ outcome: string; error: { code: string } | null }>('SELECT outcome, error FROM conversation_turns WHERE conversation_id = $1', [conv.id]);
    expect(turns).toEqual([{ outcome: 'error', error: expect.objectContaining({ code: 'ai.failed' }) }]);
  });

  it('counts an evaluation’s calls as evaluations', async () => {
    const conversations = new Conversations(world.db, ana);
    const conv = await conversations.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' });
    await runTurn(
      { services: world.services, who: ana, conversations, model: scripted, retryDelay: () => 0, purpose: 'eval' },
      { conversation: conv, text: 'Hello', unattended: true },
      () => undefined,
      new AbortController().signal,
    );
    expect(await world.db.query('SELECT purpose FROM ai_usage WHERE conversation_id = $1', [conv.id])).toEqual([{ purpose: 'eval' }]);
  });
});

describe('a conversation', () => {
  it('records each call with its model, task, time, stop and request size, and tells what the conversation cost', async () => {
    const conversations = new Conversations(world.db, ana);
    const conv = await conversations.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' });
    const events: ChatEvent[] = [];
    await runTurn({ services: world.services, who: ana, conversations, model: scripted, retryDelay: () => 0 }, { conversation: conv, text: 'Hello' }, (e) => events.push(e), new AbortController().signal);
    const rows = await world.db.query<{ purpose: string; provider: string; model_id: string | null; duration_ms: number; stop: string; context_tokens: number }>(
      'SELECT purpose, provider, model_id, duration_ms, stop, context_tokens FROM ai_usage WHERE conversation_id = $1',
      [conv.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: 'analysis', provider: 'anthropic', stop: 'end_turn', context_tokens: 5000 });
    expect(rows[0]!.model_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows[0]!.duration_ms).toBeGreaterThanOrEqual(0);
    const here = await conversationUsage(world.db, conv.id);
    expect(here.context_tokens).toBe(5000);
    expect(here.usd).toBeGreaterThan(0);
    // The last usage event of the turn says it, next to the team's month.
    const last = events.filter((e) => e.type === 'usage').at(-1)!;
    expect(last).toMatchObject({ conversation_usd: here.usd, context_tokens: 5000 });

    // Its owner reads it with the conversation.
    const browser = await signIn('ana@demo.com');
    expect((await browser.req('POST', '/api/me/team', { team: 'demo/spain' })).status).toBe(200);
    expect((await browser.req('GET', `/api/chat/${conv.id}`)).json.usage).toEqual(here);
  });
});

describe("an organization's month", () => {
  it('adds up by day, team, person, model and task, in the time zone of the installation, and leaves other months out', async () => {
    const org = ana.organizationId;
    // A fresh organization's worth of calls: those of the test above are cleared first.
    await world.db.query('DELETE FROM ai_usage WHERE organization_id = $1', [org]);
    const at = async (when: string, input: Parameters<typeof recordUsage>[1]) => {
      await recordUsage(world.db, input);
      await world.db.query('UPDATE ai_usage SET created_at = $1 WHERE id = (SELECT id FROM ai_usage ORDER BY created_at DESC LIMIT 1)', [when]);
    };
    const base = { organizationId: org, conversationId: null };
    await at('2026-11-03T10:00:00Z', { ...base, teamId: ana.teamId, userId: ana.userId, model: 'claude-opus-5-5', cost: cost(1), provider: 'anthropic', purpose: 'build' });
    await at('2026-11-03T12:00:00Z', { ...base, teamId: ana.teamId, userId: ana.userId, model: 'claude-haiku-5-5', cost: cost(0.25), provider: 'anthropic', purpose: 'scheduled' });
    await at('2026-11-20T09:00:00Z', { ...base, teamId: eva.teamId, userId: eva.userId, model: 'llama3.3', cost: cost(0.5), provider: 'openai', purpose: 'analysis' });
    // Half past eleven on 30 November in UTC is already December in Madrid: it counts in November only in UTC.
    await at('2026-11-30T23:30:00Z', { ...base, teamId: eva.teamId, userId: eva.userId, model: 'llama3.3', cost: cost(2), provider: 'openai', purpose: 'analysis' });
    await at('2026-10-31T10:00:00Z', { ...base, teamId: ana.teamId, userId: ana.userId, model: 'claude-opus-5-5', cost: cost(9), provider: 'anthropic', purpose: 'build' });

    const utc = await organizationSpending(world.db, { organizationId: org, timeZone: 'UTC', month: '2026-11' });
    expect(utc.total_usd).toBeCloseTo(3.75, 6);
    const madrid = await organizationSpending(world.db, { organizationId: org, timeZone: 'Europe/Madrid', month: '2026-11' });
    expect(madrid.total_usd).toBeCloseTo(1.75, 6);
    expect(madrid.calls).toBe(3);
    expect(utc.days).toEqual([
      { day: '2026-11-03', usd: 1.25 },
      { day: '2026-11-20', usd: 0.5 },
      { day: '2026-11-30', usd: 2 },
    ]);
    expect(utc.teams).toEqual([
      { team: 'colombia', name: 'Colombia', usd: 2.5 },
      { team: 'spain', name: 'Spain', usd: 1.25 },
    ]);
    expect(utc.people.map((p) => [p.email, p.usd])).toEqual([
      ['eva@demo.com', 2.5],
      ['ana@demo.com', 1.25],
    ]);
    expect(utc.models).toEqual([
      { model: 'llama3.3', provider: 'openai', usd: 2.5, calls: 2 },
      { model: 'claude-opus-5-5', provider: 'anthropic', usd: 1, calls: 1 },
      { model: 'claude-haiku-5-5', provider: 'anthropic', usd: 0.25, calls: 1 },
    ]);
    expect(utc.purposes).toEqual([
      { purpose: 'analysis', usd: 2.5 },
      { purpose: 'build', usd: 1 },
      { purpose: 'scheduled', usd: 0.25 },
    ]);
    expect(utc.tokens).toEqual({ input: 4000, output: 400, cache_read: 2000, cache_write: 0 });
    // A month that is not one is the current month.
    expect((await organizationSpending(world.db, { organizationId: org, timeZone: 'UTC', month: '2026-13' })).month).toMatch(/^\d{4}-\d{2}$/);

    // Organization admins only.
    const browser = await signIn('ana@demo.com');
    const r = await browser.req('GET', '/api/admin/orgs/demo/ai/usage?month=2026-11');
    expect(r.status).toBe(200);
    expect(r.json.month).toBe('2026-11');
    const luis = await signIn('luis@demo.com');
    expect((await luis.req('GET', '/api/admin/orgs/demo/ai/usage')).status).toBe(404);
  });
});
