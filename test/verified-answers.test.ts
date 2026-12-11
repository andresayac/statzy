import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import type { ModelCall } from '../src/ai/agent.js';
import { Conversations } from '../src/ai/conversations.js';
import { saveAiSettings } from '../src/ai/registry.js';
import { compareFigures, namesPeriod, numberOf } from '../src/verified-answers.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Verified answers (FEAT-16): a lead names the figures a reference question's answer must give again, read from the
 * evidence it cites, and evaluations compare each new answer's evidence with them by arithmetic. Ana leads
 * demo/spain; Luis is a viewer there. The stand-in database answers with campaign_0 to campaign_6, 0 to 60 sales.
 */

let world: World;
let app: Hono;
let ana: Principal;
const QUERY = 'SELECT campaign, count() AS sales FROM orders GROUP BY campaign';
const reply = (content: unknown[], stop: string) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_sequence: null, stop_details: null, usage: { input_tokens: 100, output_tokens: 20 } }) as unknown as BetaMessage;
const answer = { conclusion: 'campaign_6 sold the most in October 2026: 60 sales.', findings: [{ text: 'campaign_6 has 60 sales.', confidence: 'confirmed', evidence: ['E1'] }], ruled_out: [], unverified: [], next_step: '', visuals: [] };

/** Reads the data, then answers citing it. */
const model: ModelCall = async (params) => {
  const asked = JSON.stringify(params.messages.at(-1));
  if (!asked.includes('Evidence E1')) return reply([{ type: 'tool_use', id: `toolu_${Math.random()}`, name: 'run_query', input: { sql: QUERY } }], 'tool_use');
  return reply([{ type: 'tool_use', id: `toolu_${Math.random()}`, name: 'submit_analysis', input: answer }], 'tool_use');
};

const lead = new TestClient(() => app);
const viewer = new TestClient(() => app);
let ref = '';

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', ai: { model: () => model } }).app as unknown as Hono;
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, ana).saveDataset(DATASET);
  await saveAiSettings(world.db, world.services.pool.box, { organizationId: ana.organizationId, userId: ana.userId, apiKey: 'sk-ant-test-0123456789abcdef' });
  await lead.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
  await lead.req('POST', '/api/me/team', { team: 'demo/spain' });
  await viewer.req('POST', '/api/auth/login', { email: 'luis@demo.com', password: PASSWORD });
  await viewer.req('POST', '/api/me/team', { team: 'demo/spain' });
  // The investigation a lead will verify: its answer cites E1, which holds sales and revenue per campaign.
  const mine = new Conversations(world.db, ana);
  const c = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' });
  ref = c.id;
  await mine.update(ref, { title: 'Top campaign in October 2026' });
  await mine.append(ref, 1, [
    { role: 'user', content: [{ type: 'text', text: 'Which campaign sold the most in October 2026?' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_ref', name: 'submit_analysis', input: answer }] },
  ]);
  await world.db.query(
    `INSERT INTO conversation_evidence (conversation_id, id, turn, tool, input, columns, rows, truncated) VALUES ($1, 'E1', 1, 'run_query', '{}', $2, $3, false)`,
    [
      ref,
      JSON.stringify([
        { name: 'campaign', type: 'String' },
        { name: 'sales', type: 'UInt64' },
        { name: 'revenue', type: 'Decimal(12, 2)' },
      ]),
      JSON.stringify([
        ['campaign_6', 60, '1250.50'],
        ['campaign_5', 50, '900.00'],
      ]),
    ],
  );
  await mine.share(ref, true);
});

afterAll(async () => {
  await world?.db.close();
});

describe('comparing figures', () => {
  it('finds each expected figure within its tolerance, the closest one', () => {
    const expected = [
      { label: 'Sales', value: 60, tolerance: 1 },
      { label: 'Revenue', value: 1250.5, tolerance: 0 },
    ];
    expect(compareFigures(expected, [59.5, 60.2, 1250.5])).toEqual({
      verdict: 'same',
      compared: [
        { label: 'Sales', expected: 60, tolerance: 1, found: 60.2 },
        { label: 'Revenue', expected: 1250.5, tolerance: 0, found: 1250.5 },
      ],
    });
    expect(compareFigures(expected, [61, 1250.51]).verdict).toBe('differs');
    expect(compareFigures(expected, null)).toMatchObject({ verdict: 'failed', compared: [{ found: null }, { found: null }] });
  });

  it('reads numbers databases give as text, and questions that name a year', () => {
    expect([numberOf('1250.50'), numberOf('9007199254740993'), numberOf('12 %'), numberOf(null), numberOf(7)]).toEqual([1250.5, 9007199254740992, null, null, 7]);
    expect(namesPeriod('Which campaign sold the most in October 2026?')).toBe(true);
    expect(namesPeriod('Which campaign sold the most last month?')).toBe(false);
  });
});

describe('verifying an answer', () => {
  it('is for a reference question, by a lead, from the numbers of the evidence it cites', async () => {
    expect(await lead.req('PUT', `/api/chat/${ref}/expected`, { figures: [{ label: 'x', value: 1, tolerance: 1 }], fixed_period: true })).toMatchObject({
      status: 400,
      json: { code: 'eval.not_reference' },
    });
    await lead.req('POST', `/api/chat/${ref}/reference`, { reference: true });
    const read = await lead.req('GET', `/api/chat/${ref}/figures`);
    expect(read.json).toMatchObject({ question: 'Which campaign sold the most in October 2026?', names_period: true, expected: [] });
    expect(read.json.candidates).toEqual([
      { evidence: 'E1', row: 0, column: 'sales', label: 'campaign_6 · sales', value: 60 },
      { evidence: 'E1', row: 0, column: 'revenue', label: 'campaign_6 · revenue', value: 1250.5 },
      { evidence: 'E1', row: 1, column: 'sales', label: 'campaign_5 · sales', value: 50 },
      { evidence: 'E1', row: 1, column: 'revenue', label: 'campaign_5 · revenue', value: 900 },
    ]);
    expect((await viewer.req('GET', `/api/chat/${ref}/figures`)).status).toBe(403);
  });

  it('keeps the figures chosen, for a question that names a fixed period', async () => {
    const put = (body: unknown) => lead.req('PUT', `/api/chat/${ref}/expected`, body);
    const sales = { label: 'campaign_6 · sales', value: 60, tolerance: 1 };
    const revenue = { label: 'Revenue of campaign_6', value: 1250.5, tolerance: 0.5 };
    expect(await put({ figures: [sales] })).toMatchObject({ status: 400, json: { code: 'eval.fixed_period' } });
    expect(await put({ figures: [{ ...sales, tolerance: 80 }], fixed_period: true })).toMatchObject({ status: 400, json: { code: 'eval.bad_figures' } });
    expect(await put({ figures: Array.from({ length: 13 }, (_, i) => ({ ...sales, label: `F${i}` })), fixed_period: true })).toMatchObject({
      status: 400,
      json: { code: 'eval.too_many_figures' },
    });
    expect((await viewer.req('PUT', `/api/chat/${ref}/expected`, { figures: [sales], fixed_period: true })).status).toBe(403);
    expect((await put({ figures: [sales, revenue], fixed_period: true })).json.expected).toEqual([sales, revenue]);
    expect((await lead.req('GET', `/api/chat/${ref}`)).json).toMatchObject({ reference: true, verified: 2 });
    const log = await world.db.query<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE action = 'analysis.verify'");
    expect(log.at(-1)!.details).toEqual({ figures: 2 });
  });

  it('is compared with each new answer by arithmetic: the run says how many verified answers are unchanged', async () => {
    const view = await lead.req('GET', '/api/admin/teams/demo/spain/evals');
    expect(view.json).toMatchObject({ cases: 1, verified: 1 });
    const modelId = (view.json.analysis_model ?? view.json.models[0].id) as string;
    const ask = async () => {
      await lead.req('POST', '/api/admin/teams/demo/spain/evals', { model_id: modelId, repeats: 1, reason: 'guide' });
      return vi.waitFor(
        async () => {
          const r = (await lead.req('GET', '/api/admin/teams/demo/spain/evals')).json.runs[0];
          expect(r.finished_at).toBeTruthy();
          return r;
        },
        { timeout: 10_000, interval: 50 },
      );
    };
    // The new answer's evidence has the sales (campaign_6: 60) but no revenue: it differs.
    const first = await ask();
    expect(first).toMatchObject({ reason: 'guide', verified: 1, unchanged: 0 });
    expect(first.results[0]).toMatchObject({
      case_id: ref,
      verdict: 'differs',
      compared: [
        { label: 'campaign_6 · sales', expected: 60, found: 60 },
        { label: 'Revenue of campaign_6', expected: 1250.5, found: null },
      ],
    });
    await lead.req('PUT', `/api/chat/${ref}/expected`, { figures: [{ label: 'campaign_6 · sales', value: 60, tolerance: 1 }], fixed_period: true });
    const second = await ask();
    expect(second).toMatchObject({ verified: 1, unchanged: 1, results: [{ verdict: 'same' }] });
  });

  it('goes when the question stops being a reference', async () => {
    await lead.req('POST', `/api/chat/${ref}/reference`, { reference: false });
    const [row] = await world.db.query<{ expected_figures: unknown }>('SELECT expected_figures FROM conversations WHERE id = $1', [ref]);
    expect(row!.expected_figures).toBeNull();
  });
});
