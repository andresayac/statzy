import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import type { BetaMessage, BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { createApp } from '../src/app.js';
import { addOrganizationAdmin } from '../src/access.js';
import { authenticate, type Principal } from '../src/auth.js';
import type { ModelCall } from '../src/ai/agent.js';
import { probeModel, solidPng } from '../src/ai/probe.js';
import { openAiCompatibleModel, toChatRequest } from '../src/ai/providers/openai-compatible.js';
import { addModel, addProvider, readAiSettings, resolveModel, saveAiSettings, setRoles, updateModel, updateProvider } from '../src/ai/registry.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * What an OpenAI-compatible server takes, as data, and a model's test: a few
 * tiny calls that show whether it answers, calls a tool, reads its result,
 * reads a picture and takes a system message in the middle of a conversation.
 */

const params = (over: Partial<BetaMessageStreamParams> = {}) =>
  ({
    model: 'm',
    max_tokens: 64_000,
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'system', content: 'The person looks at the sales dashboard.' },
    ],
    ...over,
  }) as BetaMessageStreamParams;

describe('kinds of server', () => {
  it('put the output limit where the server reads it, and never above what the model gives', () => {
    expect(toChatRequest(params())).toMatchObject({ max_tokens: 64_000 });
    const openai = toChatRequest(params(), { server: 'openai', maxOutputTokens: 16_384 });
    expect(openai.max_completion_tokens).toBe(16_384);
    expect(openai.max_tokens).toBeUndefined();
  });

  it('send a system message in the middle as a user message to a server that takes one only first', () => {
    expect(toChatRequest(params()).messages.at(-1)).toEqual({ role: 'system', content: 'The person looks at the sales dashboard.' });
    const single = toChatRequest(params(), { server: 'single-system' }).messages.at(-1)!;
    expect(single.role).toBe('user');
    expect(single.content).toContain('The person looks at the sales dashboard.');
  });

  it("send the key in the header the server reads: Azure's api-key, the others' bearer", async () => {
    const seen: Record<string, string>[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      seen.push(init.headers as Record<string, string>);
      return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;
    const quiet = { onBlock: () => undefined, onText: () => undefined, onThinking: () => undefined };
    await openAiCompatibleModel({ baseUrl: 'https://x.example.com/v1', apiKey: 'k1', server: 'azure' }, fetcher)(params(), quiet, new AbortController().signal);
    await openAiCompatibleModel({ baseUrl: 'https://x.example.com/v1', apiKey: 'k2' }, fetcher)(params(), quiet, new AbortController().signal);
    expect(seen[0]).toMatchObject({ 'api-key': 'k1' });
    expect(seen[0]!['authorization']).toBeUndefined();
    expect(seen[1]).toMatchObject({ authorization: 'Bearer k2' });
  });
});

/** A model that answers each check as a good one would; `fail` names checks it gets wrong; `most`, the output it takes at most. */
function fakeModel(fail: string[] = [], most = Infinity): ModelCall & { calls: BetaMessageStreamParams[] } {
  const calls: BetaMessageStreamParams[] = [];
  const reply = (content: unknown[]) =>
    ({ id: 'msg', type: 'message', role: 'assistant', model: 'm', content, stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 2 } }) as unknown as BetaMessage;
  const call = (async (p: BetaMessageStreamParams) => {
    calls.push(p);
    if (p.max_tokens > most) throw new Error(`max_tokens is too large: ${p.max_tokens}. This model supports at most ${most} completion tokens.`);
    const last = p.messages.at(-1)!;
    const text = JSON.stringify(last.content);
    if (p.messages.some((m) => (m.role as string) === 'system')) return reply([{ type: 'text', text: 'BLUE' }]);
    if (text.includes('"image"')) {
      if (fail.includes('picture')) throw new Error('This model does not read images.');
      return reply([{ type: 'text', text: 'Red.' }]);
    }
    if (text.includes('tool_result')) return reply([{ type: 'text', text: 'It is 5.' }]);
    if (p.tools?.length) {
      if (fail.includes('tool')) return reply([{ type: 'text', text: 'It is 5.' }]);
      return reply([{ type: 'tool_use', id: 't1', name: 'add', input: { a: 2, b: 3 } }]);
    }
    return reply([{ type: 'text', text: 'OK' }]);
  }) as unknown as ModelCall & { calls: BetaMessageStreamParams[] };
  call.calls = calls;
  return call;
}

describe("a model's test", () => {
  it('passes every check with a model that does each thing, and builds its own picture', async () => {
    expect(solidPng([220, 20, 20])).toMatch(/^iVBORw0KGgo/);
    const model = fakeModel();
    const { checks, usage } = await probeModel(model, 'm');
    expect(checks.map((c) => [c.check, c.ok])).toEqual([
      ['text', true],
      ['tool', true],
      ['tool_result', true],
      ['picture', true],
      ['mid_system', true],
      ['output', true],
    ]);
    expect(usage).toHaveLength(6);
    // The last asks with the assistant's own limit.
    expect(model.calls.at(-1)!.max_tokens).toBe(64_000);
    // The tool's result goes back after the model's own call.
    expect(model.calls[2]!.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  });

  it('says what failed and why, and does not ask for a tool result without a tool call', async () => {
    const { checks } = await probeModel(fakeModel(['tool', 'picture']), 'm');
    expect(checks.find((c) => c.check === 'tool')).toMatchObject({ ok: false, detail: 'It is 5.' });
    expect(checks.find((c) => c.check === 'tool_result')).toMatchObject({ ok: false, detail: 'Needs the tool call above.' });
    expect(checks.find((c) => c.check === 'picture')).toMatchObject({ ok: false, detail: 'This model does not read images.' });
    expect(checks.find((c) => c.check === 'text')!.ok).toBe(true);
  });

  it('finds a server that refuses the room the assistant asks for its answers, though it answers small calls', async () => {
    const { checks } = await probeModel(fakeModel([], 8_192), 'm');
    expect(checks.filter((c) => !c.ok).map((c) => c.check)).toEqual(['output']);
    expect(checks.find((c) => c.check === 'output')!.detail).toMatch(/at most 8192 completion tokens\. — The assistant asks for up to 64000 output tokens: set the model's most output tokens/);
  });
});

// ---------------------------------------------------------------- through the admin's routes

let world: World;
let app: Hono;
let ana: Principal;

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', ai: { model: () => fakeModel(), checkOpenAiKey: async () => ({ ok: true }) } }).app as unknown as Hono;
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
  await saveAiSettings(world.db, world.services.pool.box, { organizationId: ana.organizationId, userId: ana.userId, apiKey: 'sk-ant-test-0123456789abcdef' });
});

afterAll(async () => {
  await world?.db.close();
});

class Browser extends TestClient {
  constructor() {
    super(() => app);
  }
}

describe('the settings', () => {
  it('keep the kind of server and the most output tokens, and the assistant calls the model with them', async () => {
    const org = ana.organizationId;
    const provider = await addProvider(world.db, world.services.pool.box, { organizationId: org, kind: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-x', server: 'openai' });
    await expect(addProvider(world.db, world.services.pool.box, { organizationId: org, kind: 'openai', baseUrl: 'https://b.example.com/v1', server: 'mainframe' })).rejects.toMatchObject({
      code: 'ai.bad_server',
    });
    const model = await addModel(world.db, { organizationId: org, providerId: provider, model: 'gpt-x', priceInput: 1, priceOutput: 4, maxOutputTokens: 16_384 });
    await expect(updateModel(world.db, { organizationId: org, id: model, maxOutputTokens: 12.5 })).rejects.toMatchObject({ code: 'ai.bad_max_output' });
    await setRoles(world.db, { organizationId: org, roles: { scheduled: model } });
    expect(await resolveModel(world.db, world.services.pool.box, { organizationId: org, role: 'scheduled' })).toMatchObject({ server: 'openai', maxOutputTokens: 16_384 });
    await updateProvider(world.db, world.services.pool.box, { organizationId: org, id: provider, server: 'azure' });
    const view = await readAiSettings(world.db, org);
    expect(view.providers.find((p) => p.id === provider)).toMatchObject({ server: 'azure' });
    expect(view.providers.find((p) => p.id === provider)!.models[0]).toMatchObject({ max_output_tokens: 16_384, probe: null });
  });

  it('test a model on request, keep what passed, and count what it cost in the admin’s team', async () => {
    const browser = new Browser();
    expect((await browser.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD })).status).toBe(200);
    const view = await readAiSettings(world.db, ana.organizationId);
    const main = view.providers[0]!.models[0]!;
    const r = await browser.req('POST', `/api/admin/orgs/demo/ai/models/${main.id}/test`);
    expect(r.status).toBe(200);
    const tested = r.json.providers[0].models[0];
    expect(tested.probe.map((c: { check: string; ok: boolean }) => c.ok)).toEqual([true, true, true, true, true, true]);
    expect(tested.probed_at).toBeTruthy();
    const spent = await world.db.query<{ purpose: string; n: number }>("SELECT purpose, count(*)::int AS n FROM ai_usage WHERE purpose = 'probe' GROUP BY purpose");
    expect(spent).toEqual([{ purpose: 'probe', n: 6 }]);
    const log = await world.db.query<{ action: string }>("SELECT action FROM audit_log WHERE action = 'ai.model_test'");
    expect(log).toHaveLength(1);
  });
});
