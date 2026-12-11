import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { createApp } from '../src/app.js';
import { addOrganizationAdmin } from '../src/access.js';
import { authenticate, type Principal } from '../src/auth.js';
import type { ModelCall } from '../src/ai/agent.js';
import { Conversations } from '../src/ai/conversations.js';
import { readAiSettings, saveAiSettings } from '../src/ai/registry.js';
import { Workspace } from '../src/workspace.js';
import { checksOf, figuresFound, figuresOf, referenceCases } from '../src/evals.js';
import { questionAndAnswer } from '../src/verified-answers.js';
import { recordUsage } from '../src/ai/settings.js';
import { SELECTION_HEADER } from '../src/ai/prompt.js';
import { readUpload } from '../src/files.js';
import { buildWorld, DATASET, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/** A team's reference questions asked again with a model, each answer checked without a second model. */

describe('figures in an answer', () => {
  it('reads numbers as people write them, in either convention', () => {
    expect(figuresOf('1,234.5 and 1.234,5 and 12,5 % and 0.3, then 1,234 and 30 %')).toEqual([1234.5, 1234.5, 12.5, 0.3, 1234, 30]);
    // The digits of a name are not figures.
    expect(figuresOf('campaign_6 in Q3 sold 60')).toEqual([60]);
  });

  it('says what share of the reference figures an answer found again', () => {
    const answer = (conclusion: string) => ({ conclusion, findings: [], ruled_out: [], unverified: [], next_step: '', visuals: [] });
    expect(figuresFound(answer('North sold 60 units, 30 % less.'), answer('North: 60 units.'))).toBe(0.5);
    expect(figuresFound(answer('North sold 60 units, 30 % less.'), answer('North: 60.2 units, 30.1 % less.'))).toBe(1);
    expect(figuresFound(answer('No figures here.'), answer('60'))).toBeNull();
    expect(figuresFound(null, answer('60'))).toBeNull();
  });

  it('counts an answer without findings as citing nothing', () => {
    const bare = { conclusion: 'campaign_6.', findings: [], ruled_out: [], unverified: [], next_step: '', visuals: [] };
    expect(checksOf({ answer: bare, error: false, usd: 0 }).cited).toBe(false);
  });
});

let world: World;
let app: Hono;
let ana: Principal;
const QUERY = 'SELECT campaign, count() AS sales FROM orders GROUP BY campaign';
const reply = (content: unknown[], stop: string) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_sequence: null, stop_details: null, usage: { input_tokens: 100, output_tokens: 20 } }) as unknown as BetaMessage;
const answer = { conclusion: 'campaign_6 sells the most, 60 sales.', findings: [{ text: 'campaign_6 has 60 sales.', confidence: 'confirmed', evidence: ['E1'] }], ruled_out: [], unverified: [], next_step: '', visuals: [] };

/** The first message of each request, and something to do on the next call. */
const firstMessages: string[] = [];
let onNextCall: (() => Promise<void>) | null = null;

/** Reads the data, then answers citing it. */
const model: ModelCall = async (params) => {
  firstMessages.push(JSON.stringify(params.messages[0]));
  if (onNextCall) {
    const run = onNextCall;
    onNextCall = null;
    await run();
  }
  const asked = JSON.stringify(params.messages.at(-1));
  if (!asked.includes('Evidence E1')) return reply([{ type: 'tool_use', id: `toolu_${Math.random()}`, name: 'run_query', input: { sql: QUERY } }], 'tool_use');
  return reply([{ type: 'tool_use', id: `toolu_${Math.random()}`, name: 'submit_analysis', input: answer }], 'tool_use');
};

class Browser extends TestClient {
  constructor() {
    super(() => app);
  }
}

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', ai: { model: () => model } }).app as unknown as Hono;
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, ana).saveDataset(DATASET);
  await saveAiSettings(world.db, world.services.pool.box, { organizationId: ana.organizationId, userId: ana.userId, apiKey: 'sk-ant-test-0123456789abcdef' });
});

afterAll(async () => {
  await world?.db.close();
});

async function signIn(email: string) {
  const b = new Browser();
  expect((await b.req('POST', '/api/auth/login', { email, password: PASSWORD })).status).toBe(200);
  return b;
}

describe('evaluating a model', () => {
  it('asks nothing while the team has no reference questions', async () => {
    const browser = await signIn('ana@demo.com');
    const models = (await readAiSettings(world.db, ana.organizationId)).providers[0]!.models;
    expect((await browser.req('POST', '/api/admin/teams/demo/spain/evals', { model_id: models[0]!.id, repeats: 1 })).json.code).toBe('eval.no_cases');
  });

  it('asks the reference questions again, checks each answer, and keeps its conversations out of the list', async () => {
    // A reference question: an investigation shared with the team and offered by a lead.
    const mine = new Conversations(world.db, ana);
    const ref = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' });
    await mine.update(ref.id, { title: 'Which campaign sells the most?' });
    await mine.append(ref.id, 1, [
      { role: 'user', content: [{ type: 'text', text: 'Which campaign sells the most?' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_ref', name: 'submit_analysis', input: { ...answer, conclusion: 'campaign_6, with 60 sales; 25 % of all.' } }] },
    ]);
    await mine.share(ref.id, true);
    await mine.setReference(ref.id, true);
    expect(await referenceCases(world.db, ana.teamId)).toEqual([expect.objectContaining({ id: ref.id, question: 'Which campaign sells the most?' })]);

    const browser = await signIn('ana@demo.com');
    const view = await browser.req('GET', '/api/admin/teams/demo/spain/evals');
    expect(view.json).toMatchObject({ cases: 1, max_repeats: 3, runs: [] });
    const modelId = view.json.models[0].id as string;
    expect((await browser.req('POST', '/api/admin/teams/demo/spain/evals', { model_id: modelId, repeats: 9 })).json.code).toBe('eval.bad_repeats');
    const started = await browser.req('POST', '/api/admin/teams/demo/spain/evals', { model_id: modelId, repeats: 2 });
    expect(started.json).toMatchObject({ cases: 1 });
    expect(started.json.max_usd).toBeGreaterThan(0);

    const run = await vi.waitFor(
      async () => {
        const r = (await browser.req('GET', '/api/admin/teams/demo/spain/evals')).json.runs[0];
        expect(r.finished_at).toBeTruthy();
        return r;
      },
      { timeout: 10_000, interval: 50 },
    );
    expect(run).toMatchObject({ label: 'Claude Opus 5.5', repeats: 2, cases: 1, passed: 2, stopped: false });
    expect(run.results).toHaveLength(2);
    expect(run.results[0]).toMatchObject({ passed: true, checks: { answered: true, cited: true, no_error: true, within_budget: true }, figures: 0.5 });
    expect(run.results[0].steps).toBeGreaterThan(0);
    // The evaluation's conversations are not in the person's list.
    expect((await mine.list({ mode: 'analysis' })).conversations.map((c) => c.id)).toEqual([ref.id]);
    const log = await world.db.query("SELECT 1 FROM audit_log WHERE action = 'eval.start'");
    expect(log).toHaveLength(1);
    // Its spending is counted as evaluations, not as scheduled questions.
    expect(await world.db.query('SELECT DISTINCT purpose FROM ai_usage')).toEqual([{ purpose: 'eval' }]);
  });

  it('closes, as stopped, one whose server process stopped while it ran: it no longer holds the team up', async () => {
    const browser = await signIn('ana@demo.com');
    const run = async (beat: string) => {
      const id = randomUUID();
      await world.db.query(
        `INSERT INTO eval_runs (id, team_id, started_by, model, label, repeats, cases, started_at, beat_at) VALUES ($1, $2, $3, 'm', 'Old', 1, 3, now() - interval '1 hour', now() - $4::interval)`,
        [id, ana.teamId, ana.userId, beat],
      );
      return id;
    };
    const gone = await run('20 minutes');
    const going = await run('1 minute');
    const runs = (await browser.req('GET', '/api/admin/teams/demo/spain/evals')).json.runs as { id: string; finished_at: string | null; stopped: boolean }[];
    expect(runs.find((r) => r.id === gone)).toMatchObject({ finished_at: expect.any(String), stopped: true });
    // Heard of a minute ago: still running.
    expect(runs.find((r) => r.id === going)).toMatchObject({ finished_at: null, stopped: false });
    await world.db.query('DELETE FROM eval_runs WHERE id = ANY($1::uuid[])', [[gone, going]]);
  });

  it('asks a question again with the files and the selection it came with', async () => {
    const mine = new Conversations(world.db, ana);
    const ref = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' });
    await mine.update(ref.id, { title: 'Which region sells the most?' });
    const file = await mine.addFile(ref.id, readUpload('regions.csv', new TextEncoder().encode('region,sales\nnorth_region,60\n')));
    const selection = `${SELECTION_HEADER}\n- Selected: block "Sales by region".`;
    await mine.append(ref.id, 1, [
      { role: 'user', content: [{ type: 'platform_file', id: file.id } as never, { type: 'text', text: selection }, { type: 'text', text: 'Which region sells the most?' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_reg', name: 'submit_analysis', input: answer }] },
    ]);
    expect(await questionAndAnswer(world.db, ref.id)).toMatchObject({ question: 'Which region sells the most?', files: [file.id], selection });
    await mine.share(ref.id, true);
    await mine.setReference(ref.id, true);
    const browser = await signIn('ana@demo.com');
    const modelId = (await browser.req('GET', '/api/admin/teams/demo/spain/evals')).json.models[0].id as string;
    firstMessages.length = 0;
    expect((await browser.req('POST', '/api/admin/teams/demo/spain/evals', { model_id: modelId, repeats: 1 })).json).toMatchObject({ cases: 2 });
    await vi.waitFor(async () => expect((await browser.req('GET', '/api/admin/teams/demo/spain/evals')).json.runs[0].finished_at).toBeTruthy(), { timeout: 10_000, interval: 50 });
    const asked = firstMessages.find((m) => m.includes('Which region sells the most?'))!;
    expect(asked).toContain('north_region');
    expect(asked).toContain('Selected: block');
  });

  it('is not started once the team has spent its budget, and stops when the budget runs out while it runs', async () => {
    const browser = await signIn('ana@demo.com');
    const modelId = (await browser.req('GET', '/api/admin/teams/demo/spain/evals')).json.models[0].id as string;
    const spend = () =>
      recordUsage(world.db, { organizationId: ana.organizationId, teamId: ana.teamId, userId: ana.userId, conversationId: null, model: 'claude-opus-5-5', cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 10_000 } });
    await spend();
    expect((await browser.req('POST', '/api/admin/teams/demo/spain/evals', { model_id: modelId, repeats: 1 })).json.code).toBe('eval.no_budget');
    await world.db.query('DELETE FROM ai_usage WHERE cost_usd >= 10000');
    // Spent during the first answer: every one after would fail the same way, so the run stops there.
    onNextCall = spend;
    expect((await browser.req('POST', '/api/admin/teams/demo/spain/evals', { model_id: modelId, repeats: 3 })).status).toBe(200);
    const run = await vi.waitFor(
      async () => {
        const r = (await browser.req('GET', '/api/admin/teams/demo/spain/evals')).json.runs[0];
        expect(r.finished_at).toBeTruthy();
        return r;
      },
      { timeout: 10_000, interval: 50 },
    );
    expect(run).toMatchObject({ stopped: true });
    expect(run.results).toHaveLength(1);
    await world.db.query('DELETE FROM ai_usage WHERE cost_usd >= 10000');
  });

  it('runs only as a member of the team, with that member’s access', async () => {
    await addOrganizationAdmin(world.db, { organization: 'demo', email: 'eva@demo.com' });
    const eva = await signIn('eva@demo.com');
    const models = (await readAiSettings(world.db, ana.organizationId)).providers[0]!.models;
    expect((await eva.req('POST', '/api/admin/teams/demo/spain/evals', { model_id: models[0]!.id, repeats: 1 })).json.code).toBe('eval.not_member');
    const luis = await signIn('luis@demo.com');
    expect((await luis.req('GET', '/api/admin/teams/demo/spain/evals')).status).toBe(404);
  });
});
