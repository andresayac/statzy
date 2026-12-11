import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { importTable } from '../src/imports.js';
import { MemoryResults } from '../src/results.js';
import { dayOf, spanOf } from '../src/team-events.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * A team's calendar (FEAT-13): editors and leads write what happened on which days; every member reads it; its time
 * charts get it with the page's data (never through a share link), and the assistant reads it. Ana leads demo/spain,
 * Luis is a viewer there; Eva edits demo/colombia.
 */

let world: World;
let app: Hono;
let ana: Principal;
const lead = new TestClient(() => app);
const viewer = new TestClient(() => app);
const other = new TestClient(() => app);
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const signIn = async (client: TestClient, email: string, team: string) => {
  await client.req('POST', '/api/auth/login', { email, password: PASSWORD });
  await client.req('POST', '/api/me/team', { team });
};

beforeAll(async () => {
  world = await buildWorld();
  world.services = { ...world.services, results: new MemoryResults() };
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  await signIn(lead, 'ana@demo.com', 'demo/spain');
  await signIn(viewer, 'luis@demo.com', 'demo/spain');
  await signIn(other, 'eva@demo.com', 'demo/colombia');
});

afterAll(async () => {
  await world?.files.closeAll();
  await world?.db.close();
});

describe('days', () => {
  it('are real days written YYYY-MM-DD', () => {
    expect(dayOf('2026-02-28')).toBe('2026-02-28');
    expect(dayOf('2026-02-30')).toBeNull();
    expect(dayOf('28/02/2026')).toBeNull();
  });

  it('a page shows: its widest date range, or about a year back and a season ahead', () => {
    expect(spanOf({ period: { from: '2026-11-01', to: '2026-11-30', preset: 'last_month' }, other: { from: '2026-10-15', to: '2026-11-10' }, region: ['North'] })).toEqual({
      from: '2026-10-15',
      to: '2026-11-30',
    });
    expect(spanOf({}, new Date('2026-12-10T12:00:00Z'))).toEqual({ from: '2025-11-05', to: '2027-03-10' });
  });
});

describe('the calendar', () => {
  let launch = '';

  it('is written by editors and leads, in order of its days, and each change is in the activity log', async () => {
    const made = await lead.req('POST', '/api/events', { day: day(-3), label: '  App   launch ', kind: 'launch' });
    expect(made.json.event).toMatchObject({ day: day(-3), end_day: null, label: 'App launch', kind: 'launch', created_by: 'Ana' });
    launch = made.json.event.id;
    await lead.req('POST', '/api/events', { day: day(-10), end_day: day(-6), label: 'Winter sale', kind: 'campaign' });
    // An end on the same day is one day.
    expect((await lead.req('POST', '/api/events', { day: day(-20), end_day: day(-20), label: 'Server outage', kind: 'incident' })).json.event.end_day).toBeNull();
    const list = await viewer.req('GET', '/api/events');
    expect(list.json).toMatchObject({ can_edit: false });
    expect(list.json.events.map((e: { label: string }) => e.label)).toEqual(['Server outage', 'Winter sale', 'App launch']);
    const log = await world.db.query<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'event.%'");
    expect(log).toHaveLength(3);
  });

  it('lists the events that touch a span of days, or of one kind', async () => {
    const touching = await lead.req('GET', `/api/events?from=${day(-7)}&to=${day(-1)}`);
    expect(touching.json.events.map((e: { label: string }) => e.label)).toEqual(['Winter sale', 'App launch']);
    expect((await lead.req('GET', '/api/events?kind=incident')).json.events).toHaveLength(1);
    expect(await lead.req('GET', '/api/events?from=last+week')).toMatchObject({ status: 400, json: { code: 'event.bad_day' } });
  });

  it('refuses what is not an event, viewers writing, and other teams’ events', async () => {
    expect(await lead.req('POST', '/api/events', { day: '2026-02-30', label: 'x', kind: 'note' })).toMatchObject({ status: 400, json: { code: 'event.bad_day' } });
    expect(await lead.req('POST', '/api/events', { day: day(0), end_day: day(-1), label: 'x', kind: 'note' })).toMatchObject({ status: 400, json: { code: 'event.bad_end' } });
    expect(await lead.req('POST', '/api/events', { day: day(0), label: 'x'.repeat(81), kind: 'note' })).toMatchObject({ status: 400, json: { code: 'event.bad_label' } });
    expect(await lead.req('POST', '/api/events', { day: day(0), label: 'x', kind: 'party' })).toMatchObject({ status: 400, json: { code: 'event.bad_kind' } });
    expect(await viewer.req('POST', '/api/events', { day: day(0), label: 'x', kind: 'note' })).toMatchObject({ status: 403, json: { code: 'event.viewer' } });
    expect((await other.req('GET', '/api/events')).json.events).toEqual([]);
    expect(await other.req('DELETE', `/api/events/${launch}`)).toMatchObject({ status: 404, json: { code: 'event.not_found' } });
  });

  it('changes and deletes an event', async () => {
    const changed = await lead.req('PUT', `/api/events/${launch}`, { day: day(-2), label: 'App launch (iOS)', kind: 'launch' });
    expect(changed.json.event).toMatchObject({ id: launch, day: day(-2), label: 'App launch (iOS)' });
    expect((await lead.req('DELETE', `/api/events/${launch}`)).status).toBe(200);
    expect((await lead.req('GET', '/api/events')).json.events.map((e: { label: string }) => e.label)).not.toContain('App launch (iOS)');
  });

  it('is read by the assistant', async () => {
    const out = await new Workspace(world.services, ana).events({ from: day(-30), to: day(0) });
    expect(out.events).toEqual([
      { day: day(-20), label: 'Server outage', kind: 'incident' },
      { day: day(-10), end_day: day(-6), label: 'Winter sale', kind: 'campaign' },
    ]);
    expect((await new Workspace(world.services, ana).events({ from: day(1), to: day(2) })).note).toBe('No events in the calendar for these days.');
  });

  it('comes with a page’s data to its members, for the days it shows, and never through a share link', async () => {
    await importTable(world.db, world.files, world.services.pool, ana, {
      table: 'orders',
      fileName: 'orders.csv',
      header: ['day', 'n'],
      rows: [[day(-1), '4']],
      commaDecimals: false,
      replace: true,
    });
    const ws = new Workspace(world.services, ana);
    await ws.saveDataset({ name: 'orders_by_day', connection: 'files', sql: 'SELECT day, n FROM orders' });
    const boards = new Dashboards(world.services, ana);
    await boards.save({
      name: 'orders-board',
      doc: { title: 'Orders', data: { o: { dataset: 'orders_by_day' } }, html: '<section data-block="Orders"><pt-line-chart data="o" x="day" y="n" events="on"></pt-line-chart></section>' },
      source: 'mcp',
    });
    const data = await lead.req('GET', '/api/dashboards/orders-board/data?version=draft');
    expect(data.json.events).toEqual([
      { day: day(-20), end_day: null, label: 'Server outage', kind: 'incident' },
      { day: day(-10), end_day: day(-6), label: 'Winter sale', kind: 'campaign' },
    ]);
    // The page's own data, as a share link reads it, carries none.
    expect('events' in (await boards.data('orders-board', 'draft', {}))).toBe(false);
  });
});
