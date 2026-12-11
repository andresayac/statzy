import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createToken, createUser, removeMember, setMember } from '../src/admin.js';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { Mailer, MailMessage } from '../src/mail.js';
import { runDueSchedules, Schedules } from '../src/schedules/service.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Everything a team schedules, in one place for its leads, and a word to the
 * author when a delivery stops by itself or keeps failing: once per change.
 *
 * Team demo/spain: Ana (lead), Marta (editor, schedules), Luis (viewer).
 */

let world: World;
let app: Hono;
const who: Record<string, Principal> = {};
const ana = new TestClient(() => app);
const notices: MailMessage[] = [];
/** Deliveries fail at the mail server; the notices about them go through. */
const refusing: Mailer = {
  send: async (m) => {
    if (/stopped|keeps failing/.test(m.subject)) notices.push(m);
    else throw new Error('550 relay denied');
  },
};
const at = (iso: string | null | undefined, days = 0) => new Date(new Date(iso!).getTime() + 60_000 + days * 86_400_000);
/** Runs now the queued attempts of deliveries that reached nobody, rather than minutes later; claims nothing new. */
const retryNow = async (m: Mailer) => {
  await world.db.query("UPDATE jobs SET run_after = now() WHERE kind = 'delivery' AND state = 'queued'");
  return runDueSchedules(world.services, m, new Date(0));
};
let deliveryId = '';
let firstRun = '';

beforeAll(async () => {
  world = await buildWorld();
  await createUser(world.db, { email: 'marta@demo.com', name: 'Marta' });
  await setMember(world.db, { team: 'demo/spain', email: 'marta@demo.com', role: 'editor' });
  for (const [key, email] of [
    ['ana', 'ana@demo.com'],
    ['marta', 'marta@demo.com'],
  ] as const) {
    who[key] = (await authenticate(world.db, (await createToken(world.db, { team: 'demo/spain', email })).token))!;
  }
  await new Workspace(world.services, who['ana']!).saveDataset(DATASET);
  const boards = new Dashboards(world.services, who['marta']!);
  const saved = await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
  await boards.publish('sales', 'team', saved.version);
  const made = await new Schedules(world.services, who['marta']!, { send: async () => undefined }).create('sales', { frequency: 'daily', hour: 8, recipients: ['marta@demo.com'] });
  deliveryId = made.id;
  firstRun = made.next_run_at!;
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await ana.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
  await ana.req('POST', '/api/me/team', { team: 'demo/spain' });
});

afterAll(async () => {
  await world?.db.close();
});

describe('a delivery that keeps failing', () => {
  it('tells its author once, after the third failure in a row', async () => {
    // Each day's delivery is refused three times (it is tried again twice) before it counts as a failure.
    for (let day = 0; day < 4; day++) {
      await runDueSchedules(world.services, refusing, at(firstRun, day));
      await retryNow(refusing);
      await retryNow(refusing);
    }
    expect(notices.map((m) => [m.to, m.subject])).toEqual([['marta@demo.com', '“Sales” keeps failing']]);
    expect(notices[0]!.text).toContain('the mail server refused it');
    // To the dashboard, where its author changes it: the team's scheduled work is for its leads.
    expect(notices[0]!.text).toContain('Open it: http://127.0.0.1:4000/d/sales\n');
    expect(notices[0]!.text).not.toContain('/admin/');
    const [bell] = await world.db.query<{ subject: { href: string } }>("SELECT subject FROM notifications WHERE kind = 'schedule.failing'");
    expect(bell!.subject.href).toBe('/d/sales');
    const [row] = await world.db.query<{ failures: number; noticed: string }>('SELECT failures, noticed FROM dashboard_schedules WHERE id = $1', [deliveryId]);
    expect(row).toEqual({ failures: 4, noticed: 'failing' });
  });

  it('tells the team’s leads when it stops because its author left', async () => {
    notices.length = 0;
    // Gone from the team some other way than a lead removing her (who would know): her directory, say.
    await world.db.query("DELETE FROM team_members WHERE user_id = (SELECT id FROM users WHERE email = 'marta@demo.com')");
    await runDueSchedules(world.services, refusing, at(firstRun, 5));
    expect(notices.map((m) => [m.to, m.subject])).toEqual([['ana@demo.com', '“Sales” stopped']]);
    expect(notices[0]!.text).toContain('whoever scheduled it left the team');
    expect(notices[0]!.text).toContain('as a lead of the team');
    expect(notices[0]!.text).toContain('See what the team has scheduled: http://127.0.0.1:4000/admin/t/demo/spain?tab=scheduled');
    // Paused: nothing more runs, and nobody is told again.
    await runDueSchedules(world.services, refusing, at(firstRun, 6));
    expect(notices).toHaveLength(1);
  });
});

describe('the team’s scheduled work', () => {
  it('is listed for its leads, with how each last went', async () => {
    const r = await ana.req('GET', '/api/admin/teams/demo/spain/scheduled');
    expect(r.status).toBe(200);
    expect(r.json.deliveries).toEqual([
      expect.objectContaining({ id: deliveryId, dashboard: 'sales', title: 'Sales', kind: 'delivery', by: 'Marta', paused: true, last_error: 'owner_left' }),
    ]);
    expect(r.json.investigations).toEqual([]);
    expect(r.json.extracts).toEqual([]);
    const luis = new TestClient(() => app);
    await luis.req('POST', '/api/auth/login', { email: 'luis@demo.com', password: PASSWORD });
    expect((await luis.req('GET', '/api/admin/teams/demo/spain/scheduled')).status).toBe(404);
  });

  it('is resumed, paused and deleted by a lead, in the activity log', async () => {
    const resumed = await ana.req('PATCH', `/api/admin/teams/demo/spain/scheduled/deliveries/${deliveryId}`, { paused: false });
    expect(resumed.json).toEqual({ id: deliveryId, paused: false });
    const [row] = await world.db.query<{ paused: boolean; failures: number; noticed: string | null; next_run_at: Date }>(
      'SELECT paused, failures, noticed, next_run_at FROM dashboard_schedules WHERE id = $1',
      [deliveryId],
    );
    // Resumed, it counts from now, with a clean slate.
    expect(row).toMatchObject({ paused: false, failures: 0, noticed: null });
    expect(new Date(row!.next_run_at).getTime()).toBeGreaterThan(Date.now());
    expect((await ana.req('PATCH', `/api/admin/teams/demo/spain/scheduled/deliveries/${deliveryId}`, { paused: 'yes' })).status).toBe(400);
    expect((await ana.req('DELETE', `/api/admin/teams/demo/colombia/scheduled/deliveries/${deliveryId}`)).status).toBe(404);
    expect((await ana.req('DELETE', `/api/admin/teams/demo/spain/scheduled/deliveries/${deliveryId}`)).json).toEqual({ id: deliveryId });
    const log = await ana.req('GET', '/api/admin/teams/demo/spain/audit');
    expect(log.json.entries.map((e: { action: string }) => e.action).slice(0, 2)).toEqual(['schedule.delete', 'schedule.update']);
  });
});

describe('a delivery its author starts again', () => {
  it('counts failures from zero and tells the next trouble, as when a lead resumes it', async () => {
    const mine = new Schedules(world.services, who['ana']!, { send: async () => undefined });
    const made = await mine.create('sales', { frequency: 'daily', hour: 9, recipients: ['ana@demo.com'] });
    await world.db.query("UPDATE dashboard_schedules SET paused = true, failures = 3, noticed = 'paused' WHERE id = $1", [made.id]);
    const state = async () => (await world.db.query<{ failures: number; noticed: string | null }>('SELECT failures, noticed FROM dashboard_schedules WHERE id = $1', [made.id]))[0];
    // Changed while paused: what happened stands.
    await mine.update(made.id, { hour: 10 });
    expect(await state()).toEqual({ failures: 3, noticed: 'paused' });
    await mine.update(made.id, { paused: false });
    expect(await state()).toEqual({ failures: 0, noticed: null });
    await mine.remove(made.id);
  });
});

describe('a team that moves to another time zone', () => {
  it('sends what it scheduled at its hour in the new zone from the next run on', async () => {
    const mine = new Schedules(world.services, who['ana']!, { send: async () => undefined });
    const running = await mine.create('sales', { frequency: 'daily', hour: 9, recipients: ['ana@demo.com'] });
    const stopped = await mine.create('sales', { frequency: 'daily', hour: 9, recipients: ['ana@demo.com'] });
    await mine.update(stopped.id, { paused: true });
    const next = async (id: string) => (await world.db.query<{ next_run_at: Date | string }>('SELECT next_run_at FROM dashboard_schedules WHERE id = $1', [id]))[0]!.next_run_at;
    const hourIn = (at: Date | string, timeZone: string) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date(at));
    expect(hourIn(await next(running.id), 'Europe/Madrid')).toBe('09:00');
    const before = String(await next(stopped.id));
    const [region] = await world.db.query<{ currency: string | null; time_zone: string | null; locale: string | null }>("SELECT currency, time_zone, locale FROM teams WHERE slug = 'spain'");
    try {
      expect((await ana.req('PUT', '/api/admin/teams/demo/spain/region', { ...region, time_zone: 'America/Bogota' })).status).toBe(200);
      expect(hourIn(await next(running.id), 'America/Bogota')).toBe('09:00');
      // A paused one counts from when it starts again.
      expect(String(await next(stopped.id))).toBe(before);
    } finally {
      await ana.req('PUT', '/api/admin/teams/demo/spain/region', region);
      await mine.remove(running.id);
      await mine.remove(stopped.id);
    }
  });
});

describe('a member a lead takes out of the team', () => {
  it('stops what they scheduled, takes them off the team’s questions, and tells the leads in the bell', async () => {
    await createUser(world.db, { email: 'pablo@demo.com', name: 'Pablo' });
    await setMember(world.db, { team: 'demo/spain', email: 'pablo@demo.com', role: 'editor' });
    const pablo = (await authenticate(world.db, (await createToken(world.db, { team: 'demo/spain', email: 'pablo@demo.com' })).token))!;
    const ids = Object.fromEntries((await world.db.query<{ email: string; id: string }>('SELECT email, id FROM users')).map((u) => [u.email, u.id]));
    const delivery = await new Schedules(world.services, pablo, { send: async () => undefined }).create('sales', { frequency: 'daily', hour: 8, recipients: ['pablo@demo.com'] });
    // A question of his for the assistant, and one of Ana's whose answers he receives.
    const ask = "INSERT INTO analysis_schedules (id, team_id, created_by, question, frequency, hour, next_run_at) VALUES ($1, $2, $3, $4, 'daily', 8, now() + interval '1 day')";
    const his = crypto.randomUUID();
    const hers = crypto.randomUUID();
    await world.db.query(ask, [his, pablo.teamId, ids['pablo@demo.com'], 'Why did sales drop?']);
    await world.db.query(ask, [hers, pablo.teamId, ids['ana@demo.com'], 'What moved this week?']);
    await world.db.query("INSERT INTO analysis_schedule_recipients (schedule_id, user_id, token) VALUES ($1, $2, 'tok-pablo')", [hers, ids['pablo@demo.com']]);

    // Ana's bell starts empty here: what earlier tests told her is not this.
    await world.db.query('DELETE FROM notifications WHERE user_id = $1', [ids['ana@demo.com']]);
    await removeMember(world.db, { team: 'demo/spain', email: 'pablo@demo.com' });
    const paused = async (table: string, id: string) => (await world.db.query<{ paused: boolean; last_error: string }>(`SELECT paused, last_error FROM ${table} WHERE id = $1`, [id]))[0];
    expect(await paused('dashboard_schedules', delivery.id)).toEqual({ paused: true, last_error: 'owner_left' });
    expect(await paused('analysis_schedules', his)).toEqual({ paused: true, last_error: 'owner_left' });
    expect(await paused('analysis_schedules', hers)).toMatchObject({ paused: false });
    expect(await world.db.query('SELECT 1 FROM analysis_schedule_recipients WHERE user_id = $1', [ids['pablo@demo.com']])).toHaveLength(0);
    // Ana leads the team: her bell says what stopped, each once.
    const bell = await world.db.query<{ kind: string; subject: { what: string; title: string } }>(
      "SELECT kind, subject FROM notifications WHERE user_id = $1 AND kind = 'schedule.paused' ORDER BY subject->>'what'",
      [ids['ana@demo.com']],
    );
    expect(bell.map((n) => [n.subject.what, n.subject.title])).toEqual([
      ['delivery', 'Sales'],
      ['investigation', 'Why did sales drop?'],
    ]);
  });
});
