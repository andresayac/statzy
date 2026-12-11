import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import type { BetaMessage, BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { createApp } from '../src/app.js';
import { addOrganizationAdmin } from '../src/access.js';
import { authenticate, type Principal } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { loadMigrations, migrate } from '../src/migrations.js';
import { runTurn, type ChatEvent, type ModelCall } from '../src/ai/agent.js';
import { Conversations } from '../src/ai/conversations.js';
import {
  addModel,
  addProvider,
  checkChoice,
  modelChoices,
  readAiSettings,
  removeModel,
  removeProvider,
  resolveModel,
  saveAiSettings,
  setRoles,
  setTeamModels,
  updateModel,
} from '../src/ai/registry.js';
import { checkBaseUrl, costOf, keyHint } from '../src/ai/settings.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Several providers and models per organization: each task done by the model
 * the organization chose for it, and the models it offers chosen per
 * conversation, by every team or by those whose list names them.
 */

const KEY = 'sk-ant-test-0123456789abcdef';
const LOCAL = 'http://127.0.0.1:11434/v1';

describe('the migration to several providers and models', () => {
  it("copies an organization's key and model into one provider and one model that does every task, and keeps the key in one place", async () => {
    const all = await loadMigrations();
    // Up to 0061 only: a later one drops the columns it emptied.
    const db = await openDb({ dataDir: 'memory', migrations: all.filter((m) => m.version < 61) });
    try {
      const [claude, other, none] = [randomUUID(), randomUUID(), randomUUID()];
      for (const [id, slug] of [
        [claude, 'claude'],
        [other, 'other'],
        [none, 'none'],
      ] as const) {
        await db.query('INSERT INTO organizations (id, slug, name) VALUES ($1, $2, $2)', [id, slug]);
      }
      await db.query(
        `INSERT INTO organization_ai (organization_id, api_key_sealed, key_hint, model, team_monthly_limit_usd, provider)
         VALUES ($1, 'v1:claude-key', '…cdef', 'claude-sonnet-5-5', 30, 'anthropic')`,
        [claude],
      );
      await db.query(
        `INSERT INTO organization_ai (organization_id, api_key_sealed, key_hint, model, team_monthly_limit_usd, provider, base_url, price_input, price_output)
         VALUES ($1, 'v1:other-key', '', 'llama3.3', 10, 'openai', $2, 0, 0)`,
        [other, LOCAL],
      );
      await migrate(db, all.filter((m) => m.version <= 61));

      const providers = await db.query<{ organization_id: string; name: string; kind: string; base_url: string | null; api_key_sealed: string; key_hint: string }>(
        'SELECT organization_id, name, kind, base_url, api_key_sealed, key_hint FROM ai_providers ORDER BY name',
      );
      expect(providers).toEqual([
        { organization_id: claude, name: 'Anthropic', kind: 'anthropic', base_url: null, api_key_sealed: 'v1:claude-key', key_hint: '…cdef' },
        { organization_id: other, name: 'OpenAI-compatible', kind: 'openai', base_url: LOCAL, api_key_sealed: 'v1:other-key', key_hint: '' },
      ]);
      const roles = await db.query<{ organization_id: string; role: string; model: string; price_input: number | null }>(
        'SELECT r.organization_id, r.role, m.model, m.price_input FROM ai_model_roles r JOIN ai_models m ON m.id = r.model_id ORDER BY r.organization_id, r.role',
      );
      expect(roles.filter((r) => r.organization_id === claude).map((r) => [r.role, r.model])).toEqual([
        ['analysis', 'claude-sonnet-5-5'],
        ['build', 'claude-sonnet-5-5'],
        ['plan', 'claude-sonnet-5-5'],
        ['scheduled', 'claude-sonnet-5-5'],
        ['vision', 'claude-sonnet-5-5'],
      ]);
      expect(roles.filter((r) => r.organization_id === other).every((r) => r.model === 'llama3.3' && r.price_input === 0)).toBe(true);
      expect(roles.some((r) => r.organization_id === none)).toBe(false);
      // The key is kept in one place only; the teams' limit stays.
      const left = await db.query<{ api_key_sealed: string | null; model: string | null; team_monthly_limit_usd: number }>(
        'SELECT api_key_sealed, model, team_monthly_limit_usd FROM organization_ai ORDER BY team_monthly_limit_usd',
      );
      expect(left).toEqual([
        { api_key_sealed: null, model: null, team_monthly_limit_usd: 10 },
        { api_key_sealed: null, model: null, team_monthly_limit_usd: 30 },
      ]);
      // Then the emptied columns go (0091); the teams' limit stays.
      await migrate(db, all);
      const columns = await db.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'organization_ai' ORDER BY column_name");
      expect(columns.map((c) => c.column_name)).toEqual(['organization_id', 'team_monthly_limit_usd', 'updated_at', 'updated_by']);
      expect(await readAiSettings(db, claude)).toMatchObject({ configured: true, provider: 'anthropic', model: 'claude-sonnet-5-5', key_hint: '…cdef', team_monthly_limit_usd: 30 });
      expect(await readAiSettings(db, none)).toMatchObject({ configured: false, providers: [] });
    } finally {
      await db.close();
    }
  });
});

// ---------------------------------------------------------------- a world with an organization on Claude

let world: World;
let app: Hono;
let ana: Principal;
let eva: Principal;
const orgId = () => ana.organizationId;
const box = () => world.services.pool.box;
const seen: BetaMessageStreamParams[] = [];
/** Where the routes checked an OpenAI-compatible API, with which key and kind of server. */
const probed: { baseUrl: string; apiKey?: string; server?: string }[] = [];
let replies: string[] = [];

/** Answers each call with the next queued text, and remembers the request. */
const scripted: ModelCall = async (params, on) => {
  seen.push(JSON.parse(JSON.stringify(params)) as BetaMessageStreamParams);
  const text = replies.shift() ?? 'Done.';
  on.onBlock('text', {});
  on.onText(text);
  return {
    id: `msg_${seen.length}`,
    type: 'message',
    role: 'assistant',
    model: params.model,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as BetaMessage;
};

class Browser extends TestClient {
  constructor() {
    super(() => app);
  }
}

async function signIn(email: string, team = 'demo/spain') {
  const b = new Browser();
  expect((await b.req('POST', '/api/auth/login', { email, password: PASSWORD })).status).toBe(200);
  expect((await b.req('POST', '/api/me/team', { team })).status).toBe(200);
  return b;
}

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, {
    host: '127.0.0.1',
    locale: 'en-US',
    ai: {
      model: () => scripted,
      checkKey: async (key) => (key.includes('bad') ? { ok: false, reason: 'rejected', message: 'The API rejected this key.' } : { ok: true }),
      checkOpenAiKey: async (target) => {
        probed.push({ baseUrl: target.baseUrl, apiKey: target.apiKey, ...(target.server ? { server: target.server } : {}) });
        return target.baseUrl.includes('down') ? { ok: false, reason: 'unreachable', message: 'Could not reach it.' } : { ok: true };
      },
    },
  }).app as unknown as Hono;
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  eva = (await authenticate(world.db, world.tokens.evaColombia))!;
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
  await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, apiKey: KEY, model: 'claude-opus-5-5' });
});

afterAll(async () => {
  await world?.db.close();
});

afterEach(() => {
  seen.length = 0;
  replies = [];
});

/** The model rows of the organization, by model name. */
async function modelIds(): Promise<Record<string, string>> {
  const view = await readAiSettings(world.db, orgId());
  return Object.fromEntries(view.providers.flatMap((p) => p.models.map((m) => [m.model, m.id])));
}

describe('several providers and models', () => {
  let localProvider = '';
  let llama = '';
  let opus = '';

  it('adds a provider with its own key and models, and refuses what could not be used', async () => {
    localProvider = await addProvider(world.db, box(), { organizationId: orgId(), kind: 'openai', baseUrl: `${LOCAL}/` });
    // Named after its address when no name is given; another with the same name is refused.
    expect((await readAiSettings(world.db, orgId())).providers.map((p) => p.name)).toEqual(['Anthropic', '127.0.0.1:11434']);
    await expect(addProvider(world.db, box(), { organizationId: orgId(), kind: 'openai', baseUrl: LOCAL, name: 'Anthropic' })).rejects.toMatchObject({ code: 'ai.provider_exists' });
    await expect(addProvider(world.db, box(), { organizationId: orgId(), kind: 'anthropic' })).rejects.toMatchObject({ code: 'ai.key_required' });
    await expect(addProvider(world.db, box(), { organizationId: orgId(), kind: 'gemini', apiKey: KEY })).rejects.toMatchObject({ code: 'ai.bad_provider' });
    // Another provider's model needs its prices: the team's budget is in dollars.
    await expect(addModel(world.db, { organizationId: orgId(), providerId: localProvider, model: 'llama3.3' })).rejects.toMatchObject({ code: 'ai.prices_required' });
    llama = await addModel(world.db, { organizationId: orgId(), providerId: localProvider, model: 'llama3.3', label: 'Local Llama', priceInput: 0, priceOutput: 0 });
    await expect(addModel(world.db, { organizationId: orgId(), providerId: localProvider, model: 'llama3.3', priceInput: 0, priceOutput: 0 })).rejects.toMatchObject({ code: 'ai.model_exists' });
    // Claude's models are the platform's list, and their prices the platform's to know.
    const anthropic = (await readAiSettings(world.db, orgId())).providers[0]!;
    await expect(addModel(world.db, { organizationId: orgId(), providerId: anthropic.id, model: 'claude-made-up' })).rejects.toMatchObject({ code: 'ai.bad_model' });
    const haiku = await addModel(world.db, { organizationId: orgId(), providerId: anthropic.id, model: 'claude-haiku-5-5', priceInput: 99, priceOutput: 99 });
    // Another organization's provider is not found.
    await expect(addModel(world.db, { organizationId: randomUUID(), providerId: localProvider, model: 'x', priceInput: 0, priceOutput: 0 })).rejects.toMatchObject({ code: 'ai.not_found' });
    const view = await readAiSettings(world.db, orgId());
    expect(view.providers[0]!.models.find((m) => m.id === haiku)).toMatchObject({ name: 'Claude Haiku 5.5', price_input: null, offered: false });
    expect(view.providers[1]!.models).toEqual([expect.objectContaining({ id: llama, name: 'Local Llama', price_input: 0, price_output: 0 })]);
    opus = (await modelIds())['claude-opus-5-5']!;
  });

  it('gives each task its model: the conversation, the schedule and the picture each use theirs', async () => {
    await setRoles(world.db, { organizationId: orgId(), roles: { analysis: llama, scheduled: llama } });
    await expect(setRoles(world.db, { organizationId: orgId(), roles: { summary: llama } })).rejects.toMatchObject({ code: 'ai.bad_roles' });
    await expect(setRoles(world.db, { organizationId: orgId(), roles: { build: randomUUID() } })).rejects.toMatchObject({ code: 'ai.not_found' });
    expect((await readAiSettings(world.db, orgId())).roles).toEqual({ build: opus, plan: opus, analysis: llama, scheduled: llama, vision: opus });
    expect(await resolveModel(world.db, box(), { organizationId: orgId(), role: 'analysis' })).toMatchObject({
      provider: 'openai',
      model: 'llama3.3',
      baseUrl: LOCAL,
      price: { input: 0, output: 0 },
      label: 'Local Llama',
    });
    expect(await resolveModel(world.db, box(), { organizationId: orgId(), role: 'vision' })).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5', apiKey: KEY });

    // An analysis turn runs on the analysis model and is counted at its prices, for its task.
    const conversations = new Conversations(world.db, ana);
    const conv = await conversations.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' });
    const events: ChatEvent[] = [];
    replies.push('Hello.');
    await runTurn({ services: world.services, who: ana, conversations, model: scripted, retryDelay: () => 0 }, { conversation: conv, text: 'Hello' }, (e) => events.push(e), new AbortController().signal);
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
    expect(seen[0]!.model).toBe('llama3.3');
    const usage = await world.db.query<{ model: string; provider: string; purpose: string; cost_usd: number }>(
      'SELECT model, provider, purpose, cost_usd FROM ai_usage WHERE conversation_id = $1',
      [conv.id],
    );
    expect(usage).toEqual([{ model: 'llama3.3', provider: 'openai', purpose: 'analysis', cost_usd: 0 }]);
  });

  it("lets people choose an offered model for a conversation, within their team's list", async () => {
    // Nothing offered: there is nothing to choose.
    expect((await modelChoices(world.db, { organizationId: orgId(), teamId: ana.teamId })).models).toEqual([]);
    await expect(checkChoice(world.db, { organizationId: orgId(), teamId: ana.teamId, modelId: llama })).rejects.toMatchObject({ code: 'ai.model_not_offered' });
    await updateModel(world.db, { organizationId: orgId(), id: llama, offered: true });
    await updateModel(world.db, { organizationId: orgId(), id: opus, offered: true });
    const choices = await modelChoices(world.db, { organizationId: orgId(), teamId: ana.teamId });
    expect(choices.models.map((m) => m.label).sort()).toEqual(['Claude Opus 5.5', 'Local Llama']);
    expect(choices.defaults).toMatchObject({ build: { id: opus }, analysis: { id: llama, label: 'Local Llama' } });
    // A team with a list sees only the models on it.
    await setTeamModels(world.db, { organizationId: orgId(), teamId: eva.teamId, models: [opus] });
    expect((await modelChoices(world.db, { organizationId: orgId(), teamId: eva.teamId })).models.map((m) => m.id)).toEqual([opus]);
    expect(await resolveModel(world.db, box(), { organizationId: orgId(), teamId: eva.teamId, role: 'analysis', chosen: llama })).toMatchObject({ model: 'llama3.3' });
    // Chosen but not on the list: the task's model, which is llama for analysis anyway; for building, opus.
    expect(await resolveModel(world.db, box(), { organizationId: orgId(), teamId: eva.teamId, role: 'build', chosen: llama })).toMatchObject({ model: 'claude-opus-5-5' });
    expect(await resolveModel(world.db, box(), { organizationId: orgId(), teamId: ana.teamId, role: 'build', chosen: llama })).toMatchObject({ model: 'llama3.3' });
    expect((await readAiSettings(world.db, orgId())).team_models).toEqual({ colombia: [opus] });

    // Through the API: the picker's list, a new conversation on a chosen model, and back to the task's.
    const browser = await signIn('ana@demo.com');
    const list = await browser.req('GET', '/api/ai/models');
    expect(list.json.models.map((m: { id: string }) => m.id).sort()).toEqual([llama, opus].sort());
    expect((await browser.req('POST', '/api/chat', { mode: 'build', model_id: randomUUID() })).json.code).toBe('ai.model_not_offered');
    const created = await browser.req('POST', '/api/chat', { mode: 'build', model_id: llama });
    expect(created.status).toBe(200);
    expect((await browser.req('GET', `/api/chat/${created.json.id}`)).json.model_id).toBe(llama);
    const turn = await browser.req('POST', `/api/chat/${created.json.id}/messages`, { text: 'Hello' });
    expect(turn.status).toBe(200);
    expect(seen.at(-1)!.model).toBe('llama3.3');
    expect((await browser.req('PATCH', `/api/chat/${created.json.id}`, { model_id: null })).json).toEqual({ ok: true, model_id: null });
    await browser.req('POST', `/api/chat/${created.json.id}/messages`, { text: 'Again' });
    expect(seen.at(-1)!.model).toBe('claude-opus-5-5');
    // Somebody else's conversation is not theirs to change.
    const eve = await signIn('eva@demo.com', 'demo/colombia');
    expect((await eve.req('PATCH', `/api/chat/${created.json.id}`, { model_id: opus })).status).toBe(404);
    await setTeamModels(world.db, { organizationId: orgId(), teamId: eva.teamId, models: [] });
  });

  it('keeps a model or provider a task uses, and lets it go once none does', async () => {
    await expect(removeModel(world.db, { organizationId: orgId(), id: llama })).rejects.toMatchObject({ code: 'ai.model_in_use' });
    await expect(removeProvider(world.db, { organizationId: orgId(), id: localProvider })).rejects.toMatchObject({ code: 'ai.model_in_use' });
    await setRoles(world.db, { organizationId: orgId(), roles: { analysis: opus, scheduled: opus } });
    await removeModel(world.db, { organizationId: orgId(), id: llama });
    await removeProvider(world.db, { organizationId: orgId(), id: localProvider });
    expect((await readAiSettings(world.db, orgId())).providers.map((p) => p.name)).toEqual(['Anthropic']);
  });

  it('the main form changes the model of the tasks that used it, and leaves the others', async () => {
    const haiku = (await modelIds())['claude-haiku-5-5']!;
    await setRoles(world.db, { organizationId: orgId(), roles: { scheduled: haiku } });
    // Choosing a model the provider already has moves the tasks to it.
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, model: 'claude-sonnet-5-5' });
    let view = await readAiSettings(world.db, orgId());
    const sonnet = (await modelIds())['claude-sonnet-5-5']!;
    expect(view.roles).toEqual({ build: sonnet, plan: sonnet, analysis: sonnet, scheduled: haiku, vision: sonnet });
    // Opus is offered to people, so it stays; a model nobody uses or may choose would go.
    expect(Object.keys(await modelIds()).sort()).toEqual(['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5']);
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, model: 'claude-haiku-5-5' });
    view = await readAiSettings(world.db, orgId());
    expect(Object.values(view.roles).every((id) => id === haiku)).toBe(true);
    expect(Object.keys(await modelIds()).sort()).toEqual(['claude-haiku-5-5', 'claude-opus-5-5']);
    // Another provider for the main model: the tasks move to it, the old provider stays while it has a model.
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, provider: 'openai', baseUrl: LOCAL, model: 'qwen3', priceInput: 1, priceOutput: 2 });
    view = await readAiSettings(world.db, orgId());
    expect(view).toMatchObject({ provider: 'openai', model: 'qwen3', base_url: LOCAL, price_input: 1, price_output: 2 });
    expect(view.providers.map((p) => p.name)).toEqual(['Anthropic', '127.0.0.1:11434']);
    expect(view.providers[0]!.models.map((m) => m.model)).toEqual(['claude-opus-5-5']);
    // Back to Claude: the provider it already has takes the tasks again, and the unused one goes.
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, provider: 'anthropic', apiKey: KEY, model: 'claude-opus-5-5' });
    view = await readAiSettings(world.db, orgId());
    expect(view.providers.map((p) => [p.name, p.models.map((m) => m.model)])).toEqual([['Anthropic', ['claude-opus-5-5']]]);
    expect(Object.values(view.roles).every((id) => id === opus)).toBe(true);
  });

  it('the admin routes check a new key with its API, and are kept in the activity log', async () => {
    const browser = await signIn('ana@demo.com');
    // An unknown kind is refused before any API is called with the key.
    expect((await browser.req('POST', '/api/admin/orgs/demo/ai/providers', { kind: 'gemini', api_key: 'sk-bad-0123456789abcdef' })).json.code).toBe('ai.bad_provider');
    const added = await browser.req('POST', '/api/admin/orgs/demo/ai/providers', { kind: 'openai', base_url: 'https://down.example.com/v1' });
    expect(added.json.code).toBe('ai.key_unreachable');
    const ok = await browser.req('POST', '/api/admin/orgs/demo/ai/providers', { kind: 'openai', base_url: 'https://api.example.com/v1', api_key: 'sk-x', name: 'Example' });
    expect(ok.status).toBe(200);
    const model = await browser.req('POST', `/api/admin/orgs/demo/ai/providers/${ok.json.id}/models`, { model: 'gpt-x', price_input: 1, price_output: 4, offered: true });
    expect(model.status).toBe(200);
    expect((await browser.req('PUT', '/api/admin/orgs/demo/ai/roles', { roles: { plan: model.json.id } })).json.roles.plan).toBe(model.json.id);
    expect((await browser.req('PATCH', `/api/admin/orgs/demo/ai/providers/${ok.json.id}`, { api_key: 'sk-y' })).json.providers.find((p: { id: string }) => p.id === ok.json.id).key_hint).toBe('…');
    expect((await browser.req('DELETE', `/api/admin/orgs/demo/ai/providers/${ok.json.id}`)).json.code).toBe('ai.model_in_use');
    expect((await browser.req('PUT', '/api/admin/orgs/demo/teams/colombia/ai/models', { models: [model.json.id] })).json.team_models).toEqual({ colombia: [model.json.id] });
    // Only the organization's admins.
    const luis = await signIn('luis@demo.com');
    expect((await luis.req('POST', '/api/admin/orgs/demo/ai/providers', { kind: 'anthropic', api_key: KEY })).status).toBe(404);
    const log = await world.db.query<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'ai.%' ORDER BY id");
    expect(log.map((r) => r.action)).toEqual(expect.arrayContaining(['ai.provider_add', 'ai.model_add', 'ai.roles', 'ai.provider_change', 'ai.team_models']));
  });

  it('sends a saved key only to the address it was saved for, and checks the API only when something changed', async () => {
    const browser = await signIn('ana@demo.com');
    const added = await browser.req('POST', '/api/admin/orgs/demo/ai/providers', { kind: 'openai', base_url: 'https://keep.example.com/v1', api_key: 'sk-keep', server: 'azure', name: 'Kept' });
    expect(added.status).toBe(200);
    const id = added.json.id as string;
    probed.length = 0;
    // Another address without the key: refused, and the key goes nowhere.
    const moved = await browser.req('PATCH', `/api/admin/orgs/demo/ai/providers/${id}`, { base_url: 'https://elsewhere.example.com/v1' });
    expect(moved.json.code).toBe('ai.key_again');
    expect(probed).toEqual([]);
    // The same address, written otherwise, is no change: nothing is checked.
    expect((await browser.req('PATCH', `/api/admin/orgs/demo/ai/providers/${id}`, { base_url: 'https://keep.example.com/v1/', name: 'Renamed' })).status).toBe(200);
    expect(probed).toEqual([]);
    // With the key again it moves, checked with its kind of server.
    expect((await browser.req('PATCH', `/api/admin/orgs/demo/ai/providers/${id}`, { base_url: 'https://elsewhere.example.com/v1', api_key: 'sk-again' })).status).toBe(200);
    expect(probed).toEqual([{ baseUrl: 'https://elsewhere.example.com/v1', apiKey: 'sk-again', server: 'azure' }]);
    expect((await browser.req('DELETE', `/api/admin/orgs/demo/ai/providers/${id}`)).status).toBe(200);

    // The main model at an OpenAI-compatible API: saving the form as it is (a team's limit) checks nothing.
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, provider: 'openai', baseUrl: 'https://main.example.com/v1', apiKey: 'sk-main', model: 'gpt-main', priceInput: 1, priceOutput: 2 });
    await world.db.query("UPDATE ai_providers SET server = 'azure' WHERE organization_id = $1 AND kind = 'openai'", [orgId()]);
    probed.length = 0;
    const limit = await browser.req('PUT', '/api/admin/orgs/demo/ai', { provider: 'openai', base_url: 'https://main.example.com/v1', model: 'gpt-main', team_monthly_limit_usd: 40 });
    expect(limit.status).toBe(200);
    expect(probed).toEqual([]);
    expect((await browser.req('PUT', '/api/admin/orgs/demo/ai', { provider: 'openai', base_url: 'https://other.example.com/v1', model: 'gpt-main' })).json.code).toBe('ai.key_again');
    expect(probed).toEqual([]);
    expect((await browser.req('PUT', '/api/admin/orgs/demo/ai', { provider: 'openai', base_url: 'https://main.example.com/v1', model: 'gpt-main', api_key: 'sk-main-2' })).status).toBe(200);
    expect(probed).toEqual([{ baseUrl: 'https://main.example.com/v1', apiKey: 'sk-main-2', server: 'azure' }]);
    // Back to Claude, for the tests after.
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, provider: 'anthropic', apiKey: KEY, model: 'claude-opus-5-5' });
  });

  it('the main form keeps the prices of a model its provider has, forgets what was found about one it renames, and goes back to Claude with the key it kept', async () => {
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, provider: 'openai', baseUrl: LOCAL, model: 'qwen3', priceInput: 1, priceOutput: 2 });
    const local = (await readAiSettings(world.db, orgId())).providers.find((p) => p.base_url === LOCAL)!;
    await addModel(world.db, { organizationId: orgId(), providerId: local.id, model: 'llama3.3', priceInput: 0, priceOutput: 0 });
    // The form sends back the prices it showed, those of the model it had.
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, provider: 'openai', baseUrl: LOCAL, model: 'llama3.3', priceInput: 1, priceOutput: 2 });
    expect(await readAiSettings(world.db, orgId())).toMatchObject({ model: 'llama3.3', price_input: 0, price_output: 0 });
    // Prices changed with it are its new ones.
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, provider: 'openai', baseUrl: LOCAL, model: 'llama3.3', priceInput: 0.5, priceOutput: 1 });
    expect(await readAiSettings(world.db, orgId())).toMatchObject({ model: 'llama3.3', price_input: 0.5, price_output: 1 });
    // A model renamed where it is: what its test found and its output limit were the previous model's.
    await world.db.query(`UPDATE ai_models SET probe = '{"tools": true}', probed_at = now(), max_output_tokens = 4096 WHERE provider_id = $1 AND model = 'llama3.3'`, [local.id]);
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, provider: 'openai', baseUrl: LOCAL, model: 'llama4', priceInput: 0.5, priceOutput: 1 });
    const [renamed] = await world.db.query<{ probe: unknown; probed_at: unknown; max_output_tokens: unknown }>(
      "SELECT probe, probed_at, max_output_tokens FROM ai_models WHERE provider_id = $1 AND model = 'llama4'",
      [local.id],
    );
    expect(renamed).toEqual({ probe: null, probed_at: null, max_output_tokens: null });
    // Claude's provider still has its key (Opus is offered): back to it without typing the key again.
    await saveAiSettings(world.db, box(), { organizationId: orgId(), userId: ana.userId, provider: 'anthropic', model: 'claude-opus-5-5' });
    expect(await readAiSettings(world.db, orgId())).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5' });
  });

  it('counts a model it does not know at the highest price it knows, and keeps short keys and odd addresses out', () => {
    // Fable is the dearest: $8 in and $40 out a million tokens.
    expect(costOf({ input_tokens: 1_000_000, output_tokens: 1_000_000 } as never, 'claude-made-up').usd).toBeCloseTo(48, 9);
    expect(keyHint('sk-local')).toBe('…');
    expect(keyHint(KEY)).toBe('…cdef');
    expect(() => checkBaseUrl('https://api.example.com/v1?api-version=1')).toThrow(expect.objectContaining({ code: 'ai.bad_base_url' }));
    expect(() => checkBaseUrl('https://api.example.com/v1#top')).toThrow(expect.objectContaining({ code: 'ai.bad_base_url' }));
  });

  it("counts Haiku's dearer tier once a request's prompt passes 100K tokens", () => {
    const small = costOf({ input_tokens: 50_000, output_tokens: 1_000 } as never, 'claude-haiku-5-5');
    const large = costOf({ input_tokens: 150_000, output_tokens: 1_000 } as never, 'claude-haiku-5-5');
    expect(small.usd).toBeCloseTo((50_000 * 0.1 + 1_000 * 0.5) / 1_000_000, 9);
    expect(large.usd).toBeCloseTo((150_000 * 0.5 + 1_000 * 2.5) / 1_000_000, 9);
  });
});
