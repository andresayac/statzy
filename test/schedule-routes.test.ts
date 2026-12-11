import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { createToken, createUser, setMember, setPassword } from '../src/admin.js';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { Mailer, MailMessage } from '../src/mail.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';

/**
 * The delivery routes over HTTP: who may call each, what they answer, and
 * what the activity log keeps (the services themselves are tested in
 * schedules.test.ts and personal-deliveries.test.ts).
 *
 * Team demo/spain: Ana (lead), Luis (viewer) and Marta (editor).
 */

const ORIGIN = 'http://localhost';
let world: World;
let app: Hono;
const outbox: MailMessage[] = [];
const mailer: Mailer = { send: async (m) => void outbox.push(m) };

async function req(method: string, path: string, cookie: string, body?: unknown) {
  const res = await app.request(`${ORIGIN}${path}`, {
    method,
    headers: { host: 'localhost', cookie, ...(method !== 'GET' ? { origin: ORIGIN } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

async function cookieOf(email: string) {
  const res = await app.request(`${ORIGIN}/api/auth/login`, {
    method: 'POST',
    headers: { host: 'localhost', origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
  expect((await req('POST', '/api/me/team', cookie, { team: 'demo/spain' })).status).toBe(200);
  return cookie;
}

const logged = async (action: string) =>
  world.db.query<{ target: string; details: Record<string, unknown> }>('SELECT target, details FROM audit_log WHERE action = $1 ORDER BY created_at', [action]);

beforeAll(async () => {
  world = await buildWorld();
  await createUser(world.db, { email: 'marta@demo.com', name: 'Marta' });
  await setMember(world.db, { team: 'demo/spain', email: 'marta@demo.com', role: 'editor' });
  await setPassword(world.db, { email: 'marta@demo.com', password: PASSWORD });
  const marta = (await authenticate(world.db, (await createToken(world.db, { team: 'demo/spain', email: 'marta@demo.com' })).token))!;
  await new Workspace(world.services, marta).saveDataset(DATASET);
  const boards = new Dashboards(world.services, marta);
  const saved = await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
  await boards.publish('sales', 'team', saved.version);
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', mailer }).app;
});

afterAll(async () => {
  await world?.files.closeAll();
  await world?.db.close();
});

const weekly = { frequency: 'weekly', weekday: 1, hour: 8, filters: { period: 'last_7_days' }, recipients: ['ana@demo.com', 'luis@demo.com'], attach_csv: true };

describe('the delivery routes', () => {
  it('let an editor list, check, create, change, test and remove a delivery, each change in the activity log', async () => {
    const marta = await cookieOf('marta@demo.com');
    expect(await req('GET', '/api/dashboards/sales/schedules', marta)).toMatchObject({ status: 200, json: { published: true, can_create: true, schedules: [] } });
    expect(await req('POST', '/api/dashboards/sales/schedules/check', marta, { filters: { period: 'last_7_days' } })).toMatchObject({ status: 200, json: { columns: {}, check: null } });

    const created = await req('POST', '/api/dashboards/sales/schedules', marta, weekly);
    expect(created).toMatchObject({ status: 201, json: { dashboard: 'sales', frequency: 'weekly', mine: true } });
    const id = created.json.id as string;
    expect(await logged('schedule.create')).toEqual([
      { target: 'sales', details: { frequency: 'weekly', weekday: 1, hour: 8, filters: { period: 'last_7_days' }, recipients: 2, attachments: ['csv'], paused: false } },
    ]);

    expect(await req('PUT', `/api/schedules/${id}`, marta, { ...weekly, hour: 9 })).toMatchObject({ status: 200, json: { hour: 9 } });
    expect((await logged('schedule.update')).map((e) => e.details['hour'])).toEqual([9]);

    // A test goes to the person asking only.
    outbox.length = 0;
    expect((await req('POST', `/api/schedules/${id}/test`, marta)).status).toBe(200);
    expect(outbox.map((m) => m.to)).toEqual(['marta@demo.com']);

    expect(await req('DELETE', `/api/schedules/${id}`, marta)).toMatchObject({ status: 200, json: { ok: true } });
    expect(await logged('schedule.delete')).toEqual([{ target: 'sales', details: {} }]);
    expect((await req('GET', '/api/dashboards/sales/schedules', marta)).json.schedules).toEqual([]);
  });

  it('refuse a viewer the team’s deliveries, and let them send the dashboard to themselves', async () => {
    const luis = await cookieOf('luis@demo.com');
    expect(await req('GET', '/api/dashboards/sales/schedules', luis)).toMatchObject({ status: 403, json: { code: 'schedule.forbidden' } });
    expect(await req('POST', '/api/dashboards/sales/schedules', luis, weekly)).toMatchObject({ status: 403, json: { code: 'schedule.forbidden' } });

    const mine = await req('POST', '/api/dashboards/sales/subscriptions', luis, { frequency: 'daily', hour: 7, filters: { period: 'yesterday' } });
    expect(mine).toMatchObject({ status: 201, json: { dashboard: 'sales', frequency: 'daily' } });
    expect((await logged('schedule.create')).at(-1)).toMatchObject({ target: 'sales', details: { frequency: 'daily', recipients: 1, personal: true } });
    expect((await req('GET', '/api/dashboards/sales/subscriptions', luis)).json).toMatchObject({ deliveries: [{ id: mine.json.id }] });
    expect((await req('GET', '/api/me/subscriptions', luis)).json.deliveries.map((d: { id: string }) => d.id)).toEqual([mine.json.id]);
  });

  it('answer only with a session in a team', async () => {
    expect(await req('GET', '/api/dashboards/sales/schedules', '')).toMatchObject({ status: 401, json: { code: 'auth.required' } });
    expect(await req('POST', '/api/schedules/00000000-0000-4000-8000-000000000000/test', '')).toMatchObject({ status: 401 });
  });
});
