import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createToken, createUser, setMember } from '../src/admin.js';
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
    for (let day = 0; day < 4; day++) await runDueSchedules(world.services, refusing, at(firstRun, day));
    expect(notices.map((m) => [m.to, m.subject])).toEqual([['marta@demo.com', '“Sales” keeps failing']]);
    expect(notices[0]!.text).toContain('the mail server refused it');
    expect(notices[0]!.text).toContain('/admin/t/demo/spain?tab=scheduled');
    expect(notices[0]!.html).toContain('See what the team has scheduled');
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
