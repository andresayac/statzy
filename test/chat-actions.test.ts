import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { ModelCall } from '../src/ai/agent.js';
import { saveAiSettings } from '../src/ai/registry.js';
import { parseProposal, PROPOSE_DELIVERY_TOOL, PROPOSE_QUESTION_TOOL } from '../src/ai/platform-actions.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Schedules the assistant proposes: nothing is set up until the person
 * confirms on a card; then it is set up as they would in the form, with their
 * permissions, and the assistant is told how it went.
 */

let world: World;
let app: Hono;
const replies: { content: unknown[]; stop_reason: string }[] = [];
const model: ModelCall = async (params) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: params.model, ...replies.shift()!, stop_sequence: null, stop_details: null, usage: { input_tokens: 10, output_tokens: 2 } }) as unknown as BetaMessage;

class Browser extends TestClient {
  constructor() {
    super(() => app);
  }
  async say(conversation: string, text: string) {
    const r = await this.req('POST', `/api/chat/${conversation}/messages`, { text });
    return r.text
      .split('\n\n')
      .map((chunk) => /^data: (.*)$/m.exec(chunk)?.[1])
      .filter((x): x is string => Boolean(x))
      .map((d) => JSON.parse(d) as { type: string; [k: string]: any }); // eslint-disable-line @typescript-eslint/no-explicit-any
  }
}

async function signIn(email: string) {
  const b = new Browser();
  expect((await b.req('POST', '/api/auth/login', { email, password: PASSWORD })).status).toBe(200);
  expect((await b.req('POST', '/api/me/team', { team: 'demo/spain' })).status).toBe(200);
  return b;
}

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', mailer: { send: async () => undefined }, ai: { model: () => model } }).app as unknown as Hono;
  const ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  await saveAiSettings(world.db, world.services.pool.box, { organizationId: ana.organizationId, userId: ana.userId, apiKey: 'sk-ant-test-0123456789abcdef' });
  await new Workspace(world.services, ana).saveDataset(DATASET);
  await new Dashboards(world.services, ana).save({ name: 'sales', doc: sampleDashboard(), source: 'mcp' });
});

afterAll(async () => {
  await world?.db.close();
});

const question = { question: 'Did returns go above 5 % last week?', frequency: 'weekly', weekday: 1, hour: 8, alert_when: 'only when returns go above 5 %' };

describe('a schedule the assistant proposes', () => {
  it('is offered every day, weekday, week or month: every hour is for alerts, which it does not propose', () => {
    for (const tool of [PROPOSE_DELIVERY_TOOL, PROPOSE_QUESTION_TOOL]) {
      const frequency = (tool.input_schema.properties as Record<string, { enum?: string[] }>)['frequency']!;
      expect(frequency.enum).toEqual(['daily', 'weekdays', 'weekly', 'monthly']);
    }
    expect(parseProposal('propose_delivery', { dashboard: 'sales', frequency: 'hourly', hour: 8, recipients: ['ana@demo.com'] })).toHaveProperty('error');
    expect(parseProposal('propose_question', { question: 'Sales?', frequency: 'hourly', hour: 8 })).toHaveProperty('error');
  });


  it('is set up only when the person confirms it, as they would in the form', async () => {
    const ana = await signIn('ana@demo.com');
    const c = (await ana.req('POST', '/api/chat', {})).json.id as string;
    replies.push(
      { content: [{ type: 'tool_use', id: 'toolu_p1', name: 'propose_scheduled_question', input: question }], stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: 'Confirm it on the card.' }], stop_reason: 'end_turn' },
    );
    const events = await ana.say(c, 'Tell me every Monday if returns go above 5 %');
    const proposed = events.find((e) => e.type === 'action')!;
    expect(proposed.action).toMatchObject({ app: 'statzy', tool: 'propose_scheduled_question', status: 'pending', args: question });
    expect(await world.db.query('SELECT 1 FROM analysis_schedules')).toHaveLength(0);

    const decided = await ana.req('POST', `/api/chat/${c}/actions/${proposed.action.id}`, { decision: 'confirm' });
    expect(decided.json.action).toMatchObject({ status: 'done' });
    const set = await world.db.query<{ question: string; alert_when: string; frequency: string }>('SELECT question, alert_when, frequency FROM analysis_schedules');
    expect(set).toEqual([{ question: question.question, alert_when: question.alert_when, frequency: 'weekly' }]);
    // The activity log records it as a scheduled question made in the form is, and where it was proposed.
    const logged = await world.db.query<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE action = 'investigation.create'");
    expect(logged).toEqual([{ details: expect.objectContaining({ question: question.question, frequency: 'weekly', recipients: 1, proposed_in: c }) }]);
    // The assistant learns it with the next message.
    const note = await world.db.query<{ pending_note: string }>('SELECT pending_note FROM conversations WHERE id = $1', [c]);
    expect(note[0]!.pending_note).toContain('it is set up');
  });

  it('says why one could not be set up, and refuses a malformed one before it reaches a card', async () => {
    const ana = await signIn('ana@demo.com');
    const c = (await ana.req('POST', '/api/chat', {})).json.id as string;
    replies.push(
      { content: [{ type: 'tool_use', id: 'toolu_p2', name: 'propose_delivery', input: { dashboard: 'sales', frequency: 'weekly', hour: 8, recipients: ['ana@demo.com'] } }], stop_reason: 'tool_use' },
      { content: [{ type: 'tool_use', id: 'toolu_p3', name: 'propose_delivery', input: { dashboard: 'sales', frequency: 'daily', hour: 8, recipients: ['ana@demo.com'] } }], stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: 'Confirm it on the card.' }], stop_reason: 'end_turn' },
    );
    const events = await ana.say(c, 'Send me the sales dashboard every morning');
    const actions = events.filter((e) => e.type === 'action');
    // The weekly one without a weekday never became a card.
    expect(actions).toHaveLength(1);
    const decided = await ana.req('POST', `/api/chat/${c}/actions/${actions[0]!.action.id}`, { decision: 'confirm' });
    expect(decided.json.action.status).toBe('failed');
    expect(decided.json.action.result).toContain('Publish');
  });

  it('is never offered to a viewer as something they can set up', async () => {
    const luis = await signIn('luis@demo.com');
    const c = (await luis.req('POST', '/api/chat', {})).json.id as string;
    replies.push(
      { content: [{ type: 'tool_use', id: 'toolu_p4', name: 'propose_scheduled_question', input: question }], stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: 'Ask an editor.' }], stop_reason: 'end_turn' },
    );
    const events = await luis.say(c, 'Tell me every Monday');
    expect(events.some((e) => e.type === 'action')).toBe(false);
  });
});
