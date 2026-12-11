import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import type { BetaMessage, BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { createApp } from '../src/app.js';
import { addAreaMember, createArea, createToken, createUser, getConnection, removeAreaMember, removeMember, setMember } from '../src/admin.js';
import { clearAreaAccess, setAreaAccess } from '../src/connection-access.js';
import { authenticate, type Principal } from '../src/auth.js';
import type { ModelCall } from '../src/ai/agent.js';
import type { AnalysisAnswer } from '../src/ai/analysis.js';
import { Conversations } from '../src/ai/conversations.js';
import { saveAiSettings } from '../src/ai/registry.js';
import { setTeamAiLimit } from '../src/ai/settings.js';
import { investigationMail } from '../src/investigations/mail.js';
import { Investigations, runDueInvestigations, RUNS_NOW_PER_DAY } from '../src/investigations/service.js';
import { claimTurn } from '../src/turns.js';
import type { Mailer, MailMessage } from '../src/mail.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';

/**
 * Scheduled investigations: a question the analysis assistant asks again on
 * a schedule, as the person who set it, emailing its answer; with a
 * condition, only when the assistant finds that it holds. A scripted model
 * stands in for the API.
 *
 * Team demo/spain: Ana (lead), Luis (viewer) and Marta (editor).
 */

const KEY = 'sk-ant-test-0123456789abcdef';
let world: World;
const who: Record<string, Principal> = {};
const outbox: MailMessage[] = [];
const mailer: Mailer = { send: async (m) => void outbox.push(m) };
const of = (name: string, m: Mailer | null = mailer) => new Investigations(world.services, who[name]!, m ?? undefined);

/** What the model says next, in order; and every request it got. */
const replies: { content: unknown[]; stop_reason: BetaMessage['stop_reason'] }[] = [];
const seen: BetaMessageStreamParams[] = [];
const model = (): ModelCall => async (params, on) => {
  seen.push(JSON.parse(JSON.stringify(params)) as BetaMessageStreamParams);
  const reply = replies.shift();
  if (!reply) throw new Error('No scripted reply left');
  for (const b of reply.content as { type: string; text?: string; id?: string; name?: string }[]) {
    if (b.type === 'text') {
      on.onBlock('text', {});
      on.onText(b.text ?? '');
    } else if (b.type === 'tool_use') on.onBlock('tool', { id: b.id!, name: b.name! });
  }
  return {
    id: `msg_${seen.length}`,
    type: 'message',
    role: 'assistant',
    model: params.model,
    content: reply.content,
    stop_reason: reply.stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as BetaMessage;
};
const ai = { model };

const answer = (over: Partial<AnalysisAnswer> = {}): AnalysisAnswer => ({
  conclusion: 'Returns rose to 6.1 %, from 4.3 % the week before.',
  findings: [{ text: 'The North store returned the most.', confidence: 'likely', evidence: [] }],
  ruled_out: [],
  unverified: ['Why customers returned them.'],
  next_step: 'Look at the North store’s returns by product.',
  visuals: [],
  ...over,
});
/** The model answers at once: the answer ends the turn. */
const answers = (a: AnalysisAnswer) => {
  replies.push({ content: [{ type: 'tool_use', id: `toolu_${replies.length}_${Date.now()}`, name: 'submit_analysis', input: a }], stop_reason: 'tool_use' });
};

/** Runs what is due at the investigation's next time. */
const runNext = async (id: string, m: Mailer = mailer) => {
  const [row] = await world.db.query<{ next_run_at: Date }>('SELECT next_run_at FROM analysis_schedules WHERE id = $1', [id]);
  return runDueInvestigations(world.services, m, ai, new Date(new Date(row!.next_run_at).getTime() + 60_000));
};
const rowOf = async (id: string) =>
  (
    await world.db.query<{ paused: boolean; last_status: string | null; last_error: string | null; last_conversation_id: string | null }>(
      'SELECT paused, last_status, last_error, last_conversation_id FROM analysis_schedules WHERE id = $1',
      [id],
    )
  )[0]!;

const weekly = { question: 'How did returns go last week, and why?', frequency: 'weekly', weekday: 1, hour: 8, recipients: ['ana@demo.com', 'luis@demo.com'], language: 'en' };

beforeAll(async () => {
  world = await buildWorld();
  await createUser(world.db, { email: 'marta@demo.com', name: 'Marta' });
  await setMember(world.db, { team: 'demo/spain', email: 'marta@demo.com', role: 'editor' });
  for (const [key, email] of [
    ['ana', 'ana@demo.com'],
    ['luis', 'luis@demo.com'],
    ['marta', 'marta@demo.com'],
  ] as const) {
    who[key] = (await authenticate(world.db, (await createToken(world.db, { team: 'demo/spain', email })).token))!;
  }
});
afterAll(async () => {
  await world?.db.close();
});

describe('setting one', () => {
  it('needs email and the assistant', async () => {
    await expect(of('ana', null).create(weekly)).rejects.toThrow(/Email is not set up/);
    await expect(of('ana').create(weekly)).rejects.toThrow(/assistant is not set up/);
    expect(await of('ana').list()).toMatchObject({ mail: true, ai: false, items: [] });
    await saveAiSettings(world.db, world.services.pool.box, { organizationId: who['ana']!.organizationId, userId: who['ana']!.userId, apiKey: KEY });
    expect(await of('ana').list()).toMatchObject({ mail: true, ai: true, time_zone: 'Europe/Madrid', max_usd: 1.5 });
  });

  it('refuses what does not fit: no question, every hour, people outside the team', async () => {
    await expect(of('ana').create({ ...weekly, question: '  ' })).rejects.toThrow(/Write the question/);
    await expect(of('ana').create({ ...weekly, frequency: 'hourly' })).rejects.toThrow(/once a day at most/);
    await expect(of('ana').create({ ...weekly, recipients: ['eva@demo.com'] })).rejects.toThrow(/members of the team only: eva@demo.com is not/);
    await expect(of('ana').create({ ...weekly, recipients: [] })).rejects.toThrow(/Choose 1 to 20 people/);
    await expect(of('ana').create({ ...weekly, alert_when: 'x'.repeat(501) })).rejects.toThrow(/at most 500 characters/);
  });

  it('is saved with its next time, and only its owner sees it', async () => {
    const created = await of('ana').create(weekly);
    expect(created).toMatchObject({ question: weekly.question, alert_when: null, frequency: 'weekly', weekday: 1, hour: 8, paused: false, last_status: null, last_conversation: null });
    expect(created.recipients.map((r) => r.email)).toEqual(['ana@demo.com', 'luis@demo.com']);
    expect(new Date(created.next_run_at!).getUTCDay()).toBe(1);
    expect((await of('marta').list()).items).toEqual([]);
    await expect(of('marta').update(created.id, { paused: true })).rejects.toThrow(/no such investigation/);
    await expect(of('marta').remove(created.id)).rejects.toThrow(/no such investigation/);
  });
});

describe('a run', () => {
  it('asks the question as its owner, keeps the answer as their conversation, and emails it', async () => {
    const [item] = (await of('ana').list()).items;
    answers(answer());
    outbox.length = 0;
    seen.length = 0;
    // Two processes look at once: one runs it.
    const [a, b] = await Promise.all([runNext(item!.id), runDueInvestigations(world.services, mailer, ai, new Date(new Date(item!.next_run_at!).getTime() + 60_000))]);
    expect(a.sent + b.sent).toBe(1);
    expect(outbox.map((m) => m.to).sort()).toEqual(['ana@demo.com', 'luis@demo.com']);
    const toAna = outbox.find((m) => m.to === 'ana@demo.com')!;
    const toLuis = outbox.find((m) => m.to === 'luis@demo.com')!;
    expect(toAna.subject).toBe('Investigation: How did returns go last week, and why?');
    expect(toAna.text).toContain('Returns rose to 6.1 %, from 4.3 % the week before.');
    expect(toAna.text).toContain('- The North store returned the most. (likely)');
    expect(toAna.text).toContain('What it could not check:\n- Why customers returned them.');
    expect(toAna.text).toContain('Next step: Look at the North store’s returns by product.');
    expect(toAna.text).toContain('Every Monday at 08:00 (Europe/Madrid), because Ana scheduled this question in Spain.');
    expect(toAna.headers?.['List-Unsubscribe']).toMatch(/^<http:\/\/127\.0\.0\.1:4000\/unsubscribe\/[\w-]+>$/);
    // Only its owner opens the whole answer: it is their conversation.
    const row = await rowOf(item!.id);
    expect(row).toMatchObject({ last_status: 'sent', last_error: null, paused: false });
    expect(toAna.text).toContain(`Open the whole answer: http://127.0.0.1:4000/analysis?chat=${row.last_conversation_id}`);
    expect(toLuis.text).not.toContain('/analysis?chat=');
    const conv = await new Conversations(world.db, who['ana']!).get(row.last_conversation_id!);
    expect(conv).toMatchObject({ mode: 'analysis', title: weekly.question });
    // The assistant was told nobody is there to answer back, in the person's language.
    const context = JSON.stringify(seen[0]!.messages);
    expect(context).toContain('This question runs on a schedule (Every Monday at 08:00 (Europe/Madrid))');
    expect(context).toContain('Do not ask a question back');
    expect(context).toContain('Interface language: English');
  });

  it('records an answer that never came, and sends nothing', async () => {
    const [item] = (await of('ana').list()).items;
    replies.push({ content: [{ type: 'text', text: 'Which week do you mean?' }], stop_reason: 'end_turn' });
    outbox.length = 0;
    expect(await runNext(item!.id)).toEqual({ sent: 0, quiet: 0, failed: 1 });
    expect(await rowOf(item!.id)).toMatchObject({ last_status: 'failed', last_error: 'no_answer', paused: false });
    expect(outbox).toEqual([]);
  });

  it('with a condition: the answer must say whether it holds, and goes only when it does', async () => {
    const [item] = (await of('ana').list()).items;
    const changed = await of('ana').update(item!.id, { alert_when: 'returns go above 5 %' });
    expect(changed.alert_when).toBe('returns go above 5 %');
    // Without saying whether it holds, the answer is sent back; then it does not hold.
    replies.push({ content: [{ type: 'tool_use', id: 'toolu_x1', name: 'submit_analysis', input: answer() }], stop_reason: 'tool_use' });
    answers(answer({ alert: { holds: false, why: 'Returns were 4.2 %.' } }));
    outbox.length = 0;
    seen.length = 0;
    expect(await runNext(item!.id)).toEqual({ sent: 0, quiet: 1, failed: 0 });
    expect(outbox).toEqual([]);
    expect(await rowOf(item!.id)).toMatchObject({ last_status: 'quiet', last_error: null });
    expect(JSON.stringify(seen[0]!.messages)).toContain('wants an email only when this holds, in their words: \\"returns go above 5 %\\"');
    expect(JSON.stringify(seen[1]!.messages)).toContain('add alert, with holds');
    // It holds: the email says so first, with the warning sign.
    answers(answer({ alert: { holds: true, why: 'Returns were 6.1 %, above 5 %.' } }));
    expect(await runNext(item!.id)).toEqual({ sent: 1, quiet: 0, failed: 0 });
    const mail = outbox.find((m) => m.to === 'ana@demo.com')!;
    expect(mail.subject).toBe('⚠ Investigation: How did returns go last week, and why?');
    expect(mail.text).toContain('⚠ Returns were 6.1 %, above 5 %.');
    expect(mail.text).toContain('It is sent only when: returns go above 5 %');
    expect(mail.html).toContain('#fffbeb');
  });

  it('waits when the team has spent its assistant budget', async () => {
    const [item] = (await of('ana').list()).items;
    await setTeamAiLimit(world.db, who['ana']!.teamId, 0.01);
    outbox.length = 0;
    expect(await runNext(item!.id)).toEqual({ sent: 0, quiet: 0, failed: 1 });
    expect(await rowOf(item!.id)).toMatchObject({ last_status: 'failed', last_error: 'budget', paused: false });
    expect(outbox).toEqual([]);
    await setTeamAiLimit(world.db, who['ana']!.teamId, 100);
  });

  it('runs at the next check when asked, and not while paused', async () => {
    const [item] = (await of('ana').list()).items;
    const asked = await of('ana').runNow(item!.id);
    expect(new Date(asked.next_run_at!).getTime()).toBeLessThanOrEqual(Date.now());
    await of('ana').update(item!.id, { paused: true });
    await expect(of('ana').runNow(item!.id)).rejects.toThrow(/Resume it first/);
    expect(await runDueInvestigations(world.services, mailer, ai)).toEqual({ sent: 0, quiet: 0, failed: 0 });
    // It had failed and its owner was told; changed while paused, that stands.
    await world.db.query("UPDATE analysis_schedules SET failures = 3, noticed = 'failing' WHERE id = $1", [item!.id]);
    await of('ana').update(item!.id, { share: false });
    const state = async () => (await world.db.query<{ failures: number; noticed: string | null }>('SELECT failures, noticed FROM analysis_schedules WHERE id = $1', [item!.id]))[0];
    expect(await state()).toEqual({ failures: 3, noticed: 'failing' });
    const resumed = await of('ana').update(item!.id, { paused: false });
    expect(new Date(resumed.next_run_at!).getTime()).toBeGreaterThan(Date.now());
    // Started again by its owner as a lead would: failures count from zero, and the next trouble is told again.
    expect(await state()).toEqual({ failures: 0, noticed: null });
  });

  it('shares each answer with the team when asked: everyone it goes to opens it', async () => {
    const [item] = (await of('ana').list()).items;
    const changed = await of('ana').update(item!.id, { share: true, alert_when: null });
    expect(changed.share).toBe(true);
    answers(answer());
    outbox.length = 0;
    expect(await runNext(item!.id)).toEqual({ sent: 1, quiet: 0, failed: 0 });
    const row = await rowOf(item!.id);
    expect(outbox.map((m) => m.text.includes(`/analysis?chat=${row.last_conversation_id}`))).toEqual([true, true]);
    const [conv] = await world.db.query<{ shared_at: Date | null }>('SELECT shared_at FROM conversations WHERE id = $1', [row.last_conversation_id]);
    expect(conv!.shared_at).not.toBeNull();
    await of('ana').update(item!.id, { share: false });
  });

  it('lists only its latest shared answer among the team’s investigations', async () => {
    const [item] = (await of('ana').list()).items;
    await of('ana').update(item!.id, { share: true });
    answers(answer());
    expect(await runNext(item!.id)).toEqual({ sent: 1, quiet: 0, failed: 0 });
    const latest = (await rowOf(item!.id)).last_conversation_id;
    const shared = await new Conversations(world.db, who['luis']!).shared();
    // The run before was shared too: it opens from its email, and the list keeps the newest.
    expect(shared.filter((s) => s.question === weekly.question).map((s) => s.id)).toEqual([latest]);
    await of('ana').update(item!.id, { share: false });
  });

  it('writes to each person in the language they chose', async () => {
    const [item] = (await of('ana').list()).items;
    await world.db.query("UPDATE users SET language = 'es' WHERE email = 'luis@demo.com'");
    try {
      answers(answer());
      outbox.length = 0;
      expect(await runNext(item!.id)).toEqual({ sent: 1, quiet: 0, failed: 0 });
      expect(outbox.find((m) => m.to === 'luis@demo.com')!.subject).toBe('Investigación: How did returns go last week, and why?');
      expect(outbox.find((m) => m.to === 'ana@demo.com')!.subject).toBe('Investigation: How did returns go last week, and why?');
    } finally {
      await world.db.query("UPDATE users SET language = NULL WHERE email = 'luis@demo.com'");
    }
  });

  it('tries again a few minutes later while its owner runs the most answers at once', async () => {
    const [item] = (await of('ana').list()).items;
    const ana = who['ana']!;
    const busy = new Conversations(world.db, ana);
    const held = [];
    for (let i = 0; i < 2; i++) {
      const c = await busy.create({ model: 'claude-sonnet-4-6', dashboardId: null, mode: 'analysis' });
      held.push(await claimTurn(world.db, { conversationId: c.id, userId: ana.userId, teamId: ana.teamId }));
    }
    try {
      const before = await world.db.query<{ n: number }>('SELECT count(*)::int AS n FROM conversations WHERE schedule_id = $1', [item!.id]);
      outbox.length = 0;
      const due = await runNext(item!.id);
      expect(due).toEqual({ sent: 0, quiet: 0, failed: 0 });
      const [row] = await world.db.query<{ next_run_at: Date }>('SELECT next_run_at FROM analysis_schedules WHERE id = $1', [item!.id]);
      expect(new Date(row!.next_run_at).getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
      // Nothing of the run is left: no conversation, no email.
      expect(await world.db.query('SELECT count(*)::int AS n FROM conversations WHERE schedule_id = $1', [item!.id])).toEqual(before);
      expect(outbox).toEqual([]);
    } finally {
      for (const t of held) if (typeof t !== 'string') await t.release();
    }
  });

  it('counts a send that failed: sent when some got it, failed when nobody did', async () => {
    const [item] = (await of('ana').list()).items;
    const refusing = (who: string[]): Mailer => ({
      send: async (m) => {
        if (who.includes(m.to)) throw new Error('mailbox full');
        outbox.push(m);
      },
    });
    answers(answer());
    outbox.length = 0;
    expect(await runNext(item!.id, refusing(['luis@demo.com']))).toEqual({ sent: 1, quiet: 0, failed: 0 });
    expect(outbox.map((m) => m.to)).toEqual(['ana@demo.com']);
    expect(await rowOf(item!.id)).toMatchObject({ last_status: 'sent', last_error: 'send_failed' });
    answers(answer());
    expect(await runNext(item!.id, refusing(['ana@demo.com', 'luis@demo.com']))).toEqual({ sent: 0, quiet: 0, failed: 1 });
    expect(await rowOf(item!.id)).toMatchObject({ last_status: 'failed', last_error: 'send_failed' });
  });

  it('gives its turn back when the question cannot be prepared', async () => {
    const [item] = (await of('ana').list()).items;
    // The team's guides cannot be read for this run.
    let fail = true;
    const db = new Proxy(world.db, {
      get(target, key) {
        if (key === 'query') {
          return (sql: string, params?: unknown[]) => {
            if (fail && sql.includes('FROM team_guides')) {
              fail = false;
              return Promise.reject(new Error('guides unreadable'));
            }
            return target.query(sql, params);
          };
        }
        const value = Reflect.get(target, key) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const [row] = await world.db.query<{ next_run_at: Date }>('SELECT next_run_at FROM analysis_schedules WHERE id = $1', [item!.id]);
    expect(await runDueInvestigations({ ...world.services, db }, mailer, ai, new Date(new Date(row!.next_run_at).getTime() + 60_000))).toEqual({ sent: 0, quiet: 0, failed: 1 });
    expect(fail).toBe(false);
    expect(await world.db.query("SELECT 1 FROM running_turns WHERE user_id = $1", [who['ana']!.userId])).toEqual([]);
  });

  it('is run on demand a few times a day by each person, each time recorded', async () => {
    const created = await of('marta').create({ ...weekly, recipients: ['marta@demo.com'] });
    for (let i = 0; i < RUNS_NOW_PER_DAY; i++) await of('marta').runNow(created.id);
    await expect(of('marta').runNow(created.id)).rejects.toMatchObject({ code: 'investigation.run_limit', params: { p1: RUNS_NOW_PER_DAY } });
    await of('marta').remove(created.id);
  });

  it('stops when its owner leaves the team', async () => {
    // Ana's runs at the same time: out of the way.
    await of('ana').update((await of('ana').list()).items[0]!.id, { paused: true });
    const created = await of('marta').create({ ...weekly, recipients: ['marta@demo.com', 'ana@demo.com'] });
    // Taken out of the team, it stops at once, saying why: nothing runs.
    await removeMember(world.db, { team: 'demo/spain', email: 'marta@demo.com' });
    expect(await rowOf(created.id)).toMatchObject({ last_status: 'failed', last_error: 'owner_left', paused: true });
    expect(await runNext(created.id)).toEqual({ sent: 0, quiet: 0, failed: 0 });
    await setMember(world.db, { team: 'demo/spain', email: 'marta@demo.com', role: 'editor' });
  });
});

describe('over HTTP', () => {
  let app: Hono;
  const ORIGIN = 'http://localhost';
  const req = async (method: string, path: string, body?: unknown, cookie = '') => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        host: 'localhost',
        ...(cookie ? { cookie } : {}),
        ...(method !== 'GET' ? { origin: ORIGIN } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = res.headers.get('set-cookie');
    const text = await res.text();
    let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json, text, cookie: set ? set.split(';')[0]! : cookie };
  };

  beforeAll(() => {
    app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', mailer, ai: { model } }).app as unknown as Hono;
  });

  it('is set, changed, run and deleted by its owner, each recorded in the activity log', async () => {
    expect((await req('GET', '/api/investigations')).status).toBe(401);
    let luis = (await req('POST', '/api/auth/login', { email: 'luis@demo.com', password: PASSWORD })).cookie;
    luis = (await req('POST', '/api/me/team', { team: 'demo/spain' }, luis)).cookie;
    const page = await req('GET', '/api/investigations', undefined, luis);
    expect(page.json).toMatchObject({ mail: true, ai: true, items: [] });
    expect(page.json.audience.map((m: { email: string }) => m.email)).toContain('luis@demo.com');
    const created = await req('POST', '/api/investigations', { ...weekly, recipients: ['luis@demo.com'], alert_when: 'sales fall' }, luis);
    expect(created.status).toBe(201);
    const id = created.json.id as string;
    expect((await req('PUT', `/api/investigations/${id}`, { hour: 9, share: true }, luis)).json.hour).toBe(9);
    expect((await req('POST', `/api/investigations/${id}/run`, undefined, luis)).status).toBe(200);
    expect((await req('DELETE', `/api/investigations/${id}`, undefined, luis)).json).toEqual({ ok: true });
    const logged = await world.db.query<{ action: string; details: Record<string, unknown> }>(
      "SELECT action, details FROM audit_log WHERE action LIKE 'investigation.%' AND action <> 'investigation.unsubscribe' ORDER BY id",
    );
    expect(logged.map((l) => l.action)).toEqual(['investigation.create', 'investigation.update', 'investigation.run', 'investigation.delete']);
    expect(logged[0]!.details).toMatchObject({ question: weekly.question, alert_when: 'sales fall', frequency: 'weekly', recipients: 1, share: false });
    expect(logged[1]!.details).toMatchObject({ hour: 9, share: true });
  });

  it('stops for whoever holds the link in an email', async () => {
    const [item] = (await of('ana').list()).items;
    const [{ token }] = (await world.db.query<{ token: string }>(
      "SELECT r.token FROM analysis_schedule_recipients r JOIN users u ON u.id = r.user_id WHERE r.schedule_id = $1 AND u.email = 'luis@demo.com'",
      [item!.id],
    )) as [{ token: string }];
    const asked = await req('GET', `/unsubscribe/${token}`);
    expect(asked.status).toBe(200);
    expect(asked.text).toContain('Stop receiving “How did returns go last week, and why?”?');
    expect(asked.text).toContain('luis@demo.com gets');
    const done = await req('POST', `/unsubscribe/${token}`);
    expect(done.text).toContain('luis@demo.com will not get');
    expect((await of('ana').list()).items[0]!.recipients.map((r) => r.email)).toEqual(['ana@demo.com']);
    const logged = await world.db.query<{ action: string; target: string }>("SELECT action, target FROM audit_log WHERE action = 'investigation.unsubscribe'");
    expect(logged).toEqual([{ action: 'investigation.unsubscribe', target: 'How did returns go last week, and why?' }]);
    expect((await req('GET', `/unsubscribe/${token}`)).status).toBe(404);
  });
});

describe('who its answers go to', () => {
  it('is only people who read the team’s data as its owner does, when it is set and when it runs', async () => {
    const ana = who['ana']!;
    await createArea(world.db, { team: 'demo/spain', name: 'Field', slug: 'field' });
    await addAreaMember(world.db, { team: 'demo/spain', area: 'field', email: 'luis@demo.com' });
    const replica = await getConnection(world.db, 'demo/spain', 'replica');
    await setAreaAccess(world.db, world.services.pool.box, { teamId: ana.teamId, conn: replica, area: 'field', access: 'none', by: ana.userId });
    try {
      // Luis's area does not read the replica: what Marta reads there would reach him.
      await expect(of('marta').create({ ...weekly, recipients: ['marta@demo.com', 'luis@demo.com'] })).rejects.toMatchObject({
        code: 'investigation.reads_otherwise',
        message: expect.stringMatching(/luis@demo\.com reads some of it with another database user, or not at all/),
      });
      const created = await of('marta').create({ ...weekly, recipients: ['marta@demo.com', 'ana@demo.com'] });
      // Ana joins that area since: the next answer goes to Marta only.
      await addAreaMember(world.db, { team: 'demo/spain', area: 'field', email: 'ana@demo.com' });
      answers(answer());
      outbox.length = 0;
      expect(await runNext(created.id)).toEqual({ sent: 1, quiet: 0, failed: 0 });
      expect(outbox.map((m) => m.to)).toEqual(['marta@demo.com']);
      await of('marta').remove(created.id);
    } finally {
      await clearAreaAccess(world.db, { teamId: ana.teamId, conn: replica, area: 'field' });
      await removeAreaMember(world.db, { team: 'demo/spain', area: 'field', email: 'luis@demo.com' });
      await removeAreaMember(world.db, { team: 'demo/spain', area: 'field', email: 'ana@demo.com' });
    }
  });
});

describe('its email', () => {
  const mail = (over: Partial<Parameters<typeof investigationMail>[0]> = {}) =>
    investigationMail({
      to: 'ana@demo.com',
      question: 'Did <b>returns</b> rise?',
      alertWhen: 'returns go above 5 %',
      answer: answer({ alert: { holds: true, why: '<script>alert(1)</script> Returns were 6.1 %.' } }),
      url: 'http://127.0.0.1:4000/analysis?chat=1',
      team: 'Spain',
      scheduledBy: 'Ana',
      when: { frequency: 'weekly', weekday: 1, hour: 8 } as never,
      timeZone: 'Europe/Madrid',
      ranAt: new Date('2026-12-07T07:05:00Z'),
      stopUrl: 'http://127.0.0.1:4000/unsubscribe/t',
      language: 'en',
      locale: 'en-GB',
      ...over,
    });

  it('writes what the assistant and the person wrote as text, never as markup', () => {
    const m = mail();
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Returns were 6.1 %.');
    expect(m.html).toContain('Did &lt;b&gt;returns&lt;/b&gt; rise?');
    expect(m.text).toContain('⚠ <script>alert(1)</script> Returns were 6.1 %.');
  });

  it('writes dates as the team does, in the reader’s language', () => {
    expect(mail().text).toContain('Answered 7 Dec 2026, 08:05');
    const es = mail({ language: 'es', locale: 'es-ES' });
    expect(es.subject).toBe('⚠ Investigación: Did <b>returns</b> rise?');
    expect(es.text).toContain('Respondida 7 dic 2026, 8:05');
    expect(es.text).toContain('Qué no pudo comprobar:');
  });
});

describe('many due at once', () => {
  it('run side by side, each as a job, rather than one after another', async () => {
    const made = [await of('ana').create({ ...weekly, recipients: ['ana@demo.com'] }), await of('ana').create({ ...weekly, question: 'Which store sold least?', recipients: ['ana@demo.com'] })];
    const due = new Date(Date.now() - 60_000);
    await world.db.query('UPDATE analysis_schedules SET next_run_at = $2 WHERE id = ANY($1::uuid[])', [made.map((m) => m.id), due]);
    // A model that takes a while: run one after another, the second would start only when the first ended.
    let running = 0;
    let most = 0;
    const slow = {
      model: (): ModelCall => {
        const call = model();
        return async (params, on, signal) => {
          running++;
          most = Math.max(most, running);
          await new Promise((r) => setTimeout(r, 1_000));
          try {
            return await call(params, on, signal);
          } finally {
            running--;
          }
        };
      },
    };
    answers(answer());
    answers(answer());
    outbox.length = 0;
    expect(await runDueInvestigations(world.services, mailer, slow, new Date())).toEqual({ sent: 2, quiet: 0, failed: 0 });
    expect(most).toBe(2);
    const jobs = await world.db.query<{ state: string }>("SELECT state FROM jobs WHERE kind = 'investigation' AND subject_id = ANY($1::uuid[])", [made.map((m) => m.id)]);
    expect(jobs.map((j) => j.state)).toEqual(['done', 'done']);
    for (const m of made) await of('ana').remove(m.id);
  });
});
