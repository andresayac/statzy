import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';

/** What leaves for a channel: caught here instead of the network (real addresses are https and public). */
const posted: { url: string; headers: Headers; body: string }[] = [];
let answer = 200;
/** How long the other end takes to answer, and the most posts that were waiting at once. */
let slow = 0;
let waiting = 0;
let most = 0;
vi.mock('../src/outbound.js', async (original) => ({
  ...(await original<typeof import('../src/outbound.js')>()),
  outboundFetch: vi.fn(async (url: string, init: RequestInit) => {
    posted.push({ url: String(url), headers: new Headers(init.headers), body: String(init.body) });
    most = Math.max(most, ++waiting);
    if (slow) await new Promise((resolve) => setTimeout(resolve, slow));
    waiting--;
    return new Response('', { status: answer });
  }),
}));

const { createApp } = await import('../src/app.js');
const { authenticate } = await import('../src/auth.js');
const { createToken, createUser, setMember } = await import('../src/admin.js');
const { addOrganizationAdmin } = await import('../src/access.js');
const { Dashboards } = await import('../src/dashboards/service.js');
const { runDueSchedules, Schedules } = await import('../src/schedules/service.js');
const { Workspace } = await import('../src/workspace.js');
const { postToChannel, webhookSignature } = await import('../src/channels.js');
const { buildWorld, DATASET, PASSWORD, sampleDashboard } = await import('./helpers.js');
const { TestClient } = await import('./support/http.js');

/**
 * A team's channels outside the platform: off until the organization allows
 * them, created by leads, their address never shown or logged again, and a
 * delivery or an alert posted there with the words of its email.
 */

let world: Awaited<ReturnType<typeof buildWorld>>;
let app: Hono;
const ana = new TestClient(() => app);
const mailer = { send: async () => undefined };

beforeAll(async () => {
  world = await buildWorld();
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
  await createUser(world.db, { email: 'marta@demo.com', name: 'Marta' });
  await setMember(world.db, { team: 'demo/spain', email: 'marta@demo.com', role: 'editor' });
  const ana0 = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, ana0).saveDataset(DATASET);
  const boards = new Dashboards(world.services, ana0);
  const saved = await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
  await boards.publish('sales', 'team', saved.version);
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await ana.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
  await ana.req('POST', '/api/me/team', { team: 'demo/spain' });
});

afterAll(async () => {
  await world?.db.close();
});

beforeEach(() => {
  posted.length = 0;
  answer = 200;
});

let slack = '';
let hook = '';
let key = '';

describe('a team’s channels', () => {
  it('are off until the organization allows them', async () => {
    const refused = await ana.req('POST', '/api/admin/teams/demo/spain/channels', { name: 'Sales', kind: 'slack', url: 'https://hooks.slack.com/services/T/B/X' });
    expect(refused.status).toBe(403);
    expect(refused.json.code).toBe('channel.not_allowed');
    expect((await ana.req('PUT', '/api/admin/orgs/demo/channels', { allowed: true })).json).toEqual({ allowed: true });
    expect((await ana.req('GET', '/api/admin/orgs/demo')).json.channels).toBe(true);
  });

  it('are created with an https address, Slack’s at its webhook host; a webhook gets its signing key once', async () => {
    expect((await ana.req('POST', '/api/admin/teams/demo/spain/channels', { name: 'X', kind: 'slack', url: 'https://example.com/x' })).json.code).toBe('channel.slack_url');
    expect((await ana.req('POST', '/api/admin/teams/demo/spain/channels', { name: 'X', kind: 'webhook', url: 'http://example.com/x' })).json.code).toBe('channel.url');
    const s = await ana.req('POST', '/api/admin/teams/demo/spain/channels', { name: 'Sales', kind: 'slack', url: 'https://hooks.slack.com/services/T/B/secret' });
    expect(s.json).toMatchObject({ name: 'Sales', kind: 'slack', host: 'hooks.slack.com' });
    expect(s.json.signing_key).toBeUndefined();
    slack = s.json.id;
    const w = await ana.req('POST', '/api/admin/teams/demo/spain/channels', { name: 'Automation', kind: 'webhook', url: 'https://hooks.example.com/statzy' });
    expect(w.json.signing_key).toMatch(/^[\w-]{40,}$/);
    hook = w.json.id;
    key = w.json.signing_key;
    const list = await ana.req('GET', '/api/admin/teams/demo/spain/channels');
    expect(list.json.channels.map((c: { name: string; host: string }) => [c.name, c.host])).toEqual([
      ['Automation', 'hooks.example.com'],
      ['Sales', 'hooks.slack.com'],
    ]);
    // The address is a credential: not in the list, not in the activity log.
    expect(JSON.stringify(list.json)).not.toContain('secret');
    const log = await ana.req('GET', '/api/admin/teams/demo/spain/audit');
    expect(JSON.stringify(log.json)).not.toContain('hooks.slack.com/services');
    expect(log.json.entries[0]).toMatchObject({ action: 'channel.create', target: 'Automation', details: { kind: 'webhook', host: 'hooks.example.com' } });
  });

  it('posts a test, signed for a webhook, and says when it did not get there', async () => {
    expect((await ana.req('POST', `/api/admin/teams/demo/spain/channels/${hook}/test`)).json).toEqual({ ok: true });
    const sent = posted[0]!;
    expect(sent.url).toBe('https://hooks.example.com/statzy');
    const body = JSON.parse(sent.body);
    expect(body).toMatchObject({ event: 'test', team: 'demo/spain', figures: [{ label: 'Example' }] });
    // The receiver checks the signature with its key: HMAC-SHA256 of "timestamp.body".
    const [t, v1] = sent.headers.get('x-statzy-signature')!.split(',');
    const stamp = Number(t!.slice(2));
    expect(v1).toBe(`v1=${createHmac('sha256', key).update(`${stamp}.${sent.body}`).digest('hex')}`);
    expect(webhookSignature(key, stamp, sent.body)).toBe(sent.headers.get('x-statzy-signature'));
    answer = 404;
    const failed = await ana.req('POST', `/api/admin/teams/demo/spain/channels/${slack}/test`);
    expect(failed.json).toEqual({ ok: false, error: 'answered 404' });
    // A refusal is not tried again.
    expect(posted).toHaveLength(2);
  });

  it('tries again when the other end fails for a moment', async () => {
    answer = 503;
    const ok = await postToChannel(world.services, slack, { event: 'test', title: 't', lines: [], figures: [], url: 'https://x', open: 'Open', footer: 'f', team: 'demo/spain' }, { pauseMs: 1 });
    expect(ok).toBe(false);
    expect(posted).toHaveLength(3);
  });
});

describe('a delivery posted to channels', () => {
  it('goes to its channels with the words of its email, to nobody by email if so chosen', async () => {
    const marta = (await authenticate(world.db, (await createToken(world.db, { team: 'demo/spain', email: 'marta@demo.com' })).token))!;
    const schedules = new Schedules(world.services, marta, mailer);
    // Another team's channel, or one that is not, is refused.
    await expect(schedules.create('sales', { frequency: 'daily', hour: 8, recipients: [], channels: ['00000000-0000-0000-0000-000000000000'] })).rejects.toThrow(/not the team’s/);
    const made = await schedules.create('sales', { frequency: 'daily', hour: 8, filters: { period: 'last_7_days' }, recipients: [], channels: [slack] });
    expect(made.channels).toEqual([{ id: slack, name: 'Sales', kind: 'slack' }]);
    expect(made.recipients).toEqual([]);
    await runDueSchedules(world.services, mailer, new Date(new Date(made.next_run_at!).getTime() + 60_000));
    expect(posted).toHaveLength(1);
    const message = JSON.parse(posted[0]!.body);
    expect(message.text).toBe('Sales · Last 7 days');
    expect(JSON.stringify(message.blocks)).toContain('Sales');
    expect(JSON.stringify(message.blocks)).toContain('/d/sales?period=last_7_days');
    const [row] = await world.db.query<{ last_status: string; last_error: string | null }>('SELECT last_status, last_error FROM dashboard_schedules WHERE id = $1', [made.id]);
    expect(row).toEqual({ last_status: 'sent', last_error: null });
    delivery = made.id;
  });

  it('posts to all its channels at once: a slow one holds up no other', async () => {
    const marta = (await authenticate(world.db, (await createToken(world.db, { team: 'demo/spain', email: 'marta@demo.com' })).token))!;
    const schedules = new Schedules(world.services, marta, mailer);
    const made = await schedules.create('sales', { frequency: 'daily', hour: 8, recipients: [], channels: [slack, hook] });
    slow = 50;
    most = 0;
    try {
      await runDueSchedules(world.services, mailer, new Date(new Date(made.next_run_at!).getTime() + 60_000));
      expect(posted).toHaveLength(2);
      expect(most).toBe(2);
    } finally {
      slow = 0;
      await schedules.remove(made.id);
    }
  });

  it('posts nothing once the organization turns channels off, deliveries set up before included', async () => {
    expect((await ana.req('PUT', '/api/admin/orgs/demo/channels', { allowed: false })).json).toEqual({ allowed: false });
    try {
      const [due] = await world.db.query<{ next_run_at: Date | string }>('SELECT next_run_at FROM dashboard_schedules WHERE id = $1', [delivery]);
      await runDueSchedules(world.services, mailer, new Date(new Date(due!.next_run_at).getTime() + 60_000));
      expect(posted).toEqual([]);
      const [row] = await world.db.query<{ last_status: string; last_error: string | null }>('SELECT last_status, last_error FROM dashboard_schedules WHERE id = $1', [delivery]);
      // Nobody by email and no channel: nothing went out, and the reason says why.
      expect(row).toEqual({ last_status: 'failed', last_error: 'channels_off' });
      // Nor a test from the team's settings, nor anything else that posts.
      expect((await ana.req('POST', `/api/admin/teams/demo/spain/channels/${hook}/test`)).json).toEqual({ ok: false, error: 'The organization turned channels off.' });
      expect(posted).toEqual([]);
    } finally {
      await ana.req('PUT', '/api/admin/orgs/demo/channels', { allowed: true });
    }
  });
});

let delivery = '';
