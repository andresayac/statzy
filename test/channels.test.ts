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
    const ok = await postToChannel(world.services, slack, { event: 'test', title: 't', lines: [], figures: [], url: 'https://x', open: 'Open', footer: 'f', team: 'demo/spain', team_name: 'Spain' }, { pauseMs: 1 });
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

  it('keeps going to someone: without channels, by email to people listed', async () => {
    const schedules = await martaSchedules();
    const made = await schedules.create('sales', { frequency: 'daily', hour: 9, recipients: [], channels: [slack] });
    try {
      // Its people may be emptied while it posts to a channel.
      expect((await schedules.update(made.id, { recipients: [] })).recipients).toEqual([]);
      await expect(schedules.update(made.id, { channels: [] })).rejects.toMatchObject({ code: 'schedule.no_one' });
      const moved = await schedules.update(made.id, { channels: [], recipients: ['marta@demo.com'] });
      expect([moved.channels, moved.recipients.map((r) => r.email)]).toEqual([[], ['marta@demo.com']]);
    } finally {
      await schedules.remove(made.id);
    }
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

/** A notice as any delivery makes it. */
const sample = { event: 'test' as const, title: 't', lines: [], figures: [], url: 'https://x', open: 'Open', footer: 'f', team: 'demo/spain', team_name: 'Spain' };
const martaSchedules = async () =>
  new Schedules(world.services, (await authenticate(world.db, (await createToken(world.db, { team: 'demo/spain', email: 'marta@demo.com' })).token))!, mailer);

describe('what a channel gets', () => {
  it('a test in the team’s language, naming the team by its reference and its name', async () => {
    const [before] = await world.db.query<{ locale: string | null }>("SELECT locale FROM teams WHERE slug = 'spain'");
    await world.db.query("UPDATE teams SET locale = 'es-ES' WHERE slug = 'spain'");
    try {
      expect((await ana.req('POST', `/api/admin/teams/demo/spain/channels/${hook}/test`)).json).toEqual({ ok: true });
      const body = JSON.parse(posted[0]!.body);
      expect(body).toMatchObject({ event: 'test', team: 'demo/spain', team_name: 'Spain', figures: [{ label: 'Ejemplo', value: '1234' }] });
      expect(body.lines[0]).toMatch(/^Una prueba desde los ajustes del equipo/);
    } finally {
      await world.db.query("UPDATE teams SET locale = $1 WHERE slug = 'spain'", [before!.locale]);
    }
  });

  it('in Slack, a text escaped as its blocks are', async () => {
    expect(await postToChannel(world.services, slack, { ...sample, title: 'Q&A <!channel>' })).toBe(true);
    expect(JSON.parse(posted[0]!.body).text).toBe('Q&amp;A &lt;!channel&gt;');
  });

  it('in Microsoft Teams, an Adaptive Card with the figures as facts and a button', async () => {
    const made = await ana.req('POST', '/api/admin/teams/demo/spain/channels', { name: 'Ops', kind: 'teams', url: 'https://example.webhook.office.com/workflows/ops' });
    expect(made.json).toMatchObject({ kind: 'teams', host: 'example.webhook.office.com' });
    try {
      const notice = { ...sample, event: 'delivery' as const, title: 'Sales · Last 7 days', figures: [{ label: 'Sales', value: '210', change: '▲ 5% vs previous period' }], url: 'https://statzy.example/d/sales', open: 'Open the dashboard' };
      expect(await postToChannel(world.services, made.json.id, notice)).toBe(true);
      const card = JSON.parse(posted[0]!.body);
      expect(posted[0]!.url).toBe('https://example.webhook.office.com/workflows/ops');
      expect(card.type).toBe('message');
      expect(card.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive');
      const content = card.attachments[0].content;
      expect(content.body[0]).toMatchObject({ type: 'TextBlock', text: 'Sales · Last 7 days' });
      expect(content.body).toContainEqual({ type: 'FactSet', facts: [{ title: 'Sales', value: '210 (▲ 5% vs previous period)' }] });
      expect(content.actions).toEqual([{ type: 'Action.OpenUrl', title: 'Open the dashboard', url: 'https://statzy.example/d/sales' }]);
    } finally {
      await ana.req('DELETE', `/api/admin/teams/demo/spain/channels/${made.json.id}`);
    }
  });

  it('an alert when its condition starts to hold, as an alert of the team’s dashboard', async () => {
    const schedules = await martaSchedules();
    const made = await schedules.create('sales', {
      frequency: 'hourly',
      hour: 0,
      filters: { period: 'today' },
      recipients: [],
      channels: [hook],
      condition: { kind: 'threshold', figure: { source: 'sales', column: 'sales', aggregate: 'sum', label: 'Sales', format: 'num' }, op: 'at_least', value: 0 },
    });
    try {
      await runDueSchedules(world.services, mailer, new Date(new Date(made.next_run_at!).getTime() + 60_000));
      expect(posted).toHaveLength(1);
      const body = JSON.parse(posted[0]!.body);
      expect(body).toMatchObject({ event: 'alert.firing', team: 'demo/spain', team_name: 'Spain', dashboard: 'sales' });
      expect(body.title).toMatch(/^⚠ Sales is at or above 0/);
    } finally {
      await schedules.remove(made.id);
    }
  });
});

describe('changing a channel', () => {
  const path = (id: string) => `/api/admin/teams/demo/spain/channels/${id}`;

  it('renames it and gives it a new address, not tried yet, keeping its id', async () => {
    await world.db.query("UPDATE team_channels SET last_error = 'answered 404', last_ok_at = now() WHERE id = $1", [slack]);
    expect((await ana.req('PUT', path(slack), { url: 'https://example.com/x' })).json.code).toBe('channel.slack_url');
    expect((await ana.req('PUT', path(slack), { name: 'automation' })).json.code).toBe('channel.taken');
    expect((await ana.req('PUT', path(slack), { new_key: true })).json.code).toBe('channel.no_key');
    expect((await ana.req('PUT', path('00000000-0000-0000-0000-000000000000'), { name: 'X' })).status).toBe(404);
    const changed = await ana.req('PUT', path(slack), { name: 'Sales floor', url: 'https://hooks.slack.com/services/T/B/other' });
    expect(changed.json).toEqual({ id: slack, name: 'Sales floor', kind: 'slack', host: 'hooks.slack.com' });
    const listed = (await ana.req('GET', '/api/admin/teams/demo/spain/channels')).json.channels.find((c: { id: string }) => c.id === slack);
    expect(listed).toMatchObject({ name: 'Sales floor', last_error: null, last_ok_at: null });
    expect(await postToChannel(world.services, slack, sample)).toBe(true);
    expect(posted[0]!.url).toBe('https://hooks.slack.com/services/T/B/other');
  });

  it('gives a webhook a new signing key, shown once: the old one no longer signs its posts', async () => {
    expect((await ana.req('PUT', path(hook), { name: 'Automation' })).json.signing_key).toBeUndefined();
    const fresh = await ana.req('PUT', path(hook), { new_key: true });
    const newKey = fresh.json.signing_key as string;
    expect(newKey).toMatch(/^[\w-]{40,}$/);
    expect(newKey).not.toBe(key);
    expect((await ana.req('POST', `${path(hook)}/test`)).json).toEqual({ ok: true });
    const sent = posted[0]!;
    expect(sent.url).toBe('https://hooks.example.com/statzy');
    const signature = sent.headers.get('x-statzy-signature')!;
    const stamp = Number(signature.split(',')[0]!.slice(2));
    expect(signature).toBe(webhookSignature(newKey, stamp, sent.body));
    expect(signature).not.toBe(webhookSignature(key, stamp, sent.body));
    // The activity log says a key changed, never which.
    const log = await ana.req('GET', '/api/admin/teams/demo/spain/audit');
    expect(log.json.entries.find((e: { action: string }) => e.action === 'channel.update')).toMatchObject({ details: { host: 'hooks.example.com', new_key: true } });
    expect(JSON.stringify(log.json)).not.toContain(newKey);
    key = newKey;
  });

  it('whose address can no longer be read posts nothing, says why, and takes its address again', async () => {
    const made = await ana.req('POST', '/api/admin/teams/demo/spain/channels', { name: 'Old', kind: 'webhook', url: 'https://old.example.com/hook' });
    const id = made.json.id as string;
    try {
      await world.db.query("UPDATE team_channels SET secret = 'sealed with another key' WHERE id = $1", [id]);
      expect(await postToChannel(world.services, id, sample)).toBe(false);
      expect(posted).toEqual([]);
      expect((await ana.req('POST', `${path(id)}/test`)).json).toEqual({ ok: false, error: 'Its address can no longer be read: paste it again.' });
      expect((await ana.req('PUT', path(id), { name: 'Older' })).json.code).toBe('channel.unreadable');
      const again = await ana.req('PUT', path(id), { url: 'https://new.example.com/hook' });
      expect(again.json).toMatchObject({ host: 'new.example.com', signing_key: expect.stringMatching(/^[\w-]{40,}$/) });
      expect((await ana.req('POST', `${path(id)}/test`)).json).toEqual({ ok: true });
      expect(posted[0]!.url).toBe('https://new.example.com/hook');
    } finally {
      await ana.req('DELETE', path(id));
    }
  });
});
