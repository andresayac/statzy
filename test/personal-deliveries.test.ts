import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createToken, createUser, setMember } from '../src/admin.js';
import { authenticate, type Principal } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { Mailer, MailMessage } from '../src/mail.js';
import { MAX_PERSONAL_PER_DASHBOARD, MAX_PERSONAL_PER_PERSON, runDueSchedules, Schedules } from '../src/schedules/service.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, sampleDashboard, type World } from './helpers.js';

/**
 * "Send it to me": anyone who sees the published dashboard, readers too, has it
 * sent to themselves, read as them, and stops it themselves.
 *
 * Team demo/spain: Ana (lead), Luis (viewer), Marta (editor).
 */

let world: World;
const who: Record<string, Principal> = {};
const outbox: MailMessage[] = [];
const mailer: Mailer = { send: async (m) => void outbox.push(m) };
const schedules = (name: string, m: Mailer | null = mailer) => new Schedules(world.services, who[name]!, m ?? undefined);
const boards = (name: string) => new Dashboards(world.services, who[name]!);
const at = (iso: string | null) => new Date(new Date(iso!).getTime() + 60_000);
const daily = { frequency: 'daily', hour: 7 };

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
  await new Workspace(world.services, who['ana']!).saveDataset(DATASET);
  const saved = await boards('marta').save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
  await boards('marta').publish('sales', 'team', saved.version);
  await boards('marta').save({ name: 'draft-only', doc: sampleDashboard(), source: 'web' });
});
afterAll(async () => {
  await world?.db.close();
});

describe('sending a dashboard to oneself', () => {
  it('is for anyone who sees the published version, readers too, with email set up', async () => {
    await expect(schedules('luis', null).createPersonal('sales', daily)).rejects.toThrow(/Email is not set up/);
    await expect(schedules('luis').createPersonal('draft-only', daily)).rejects.toThrow();
    await expect(schedules('luis').createPersonal('sales', { frequency: 'hourly' })).rejects.toThrow(/at most once a day/);
    const made = await schedules('luis').createPersonal('sales', { ...daily, recipients: ['ana@demo.com'] });
    // Whatever else it asks for, it goes to the person only.
    expect(made.recipients.map((r) => r.email)).toEqual(['luis@demo.com']);
    expect(made).toMatchObject({ frequency: 'daily', hour: 7, mine: true, can_change: true });
    expect((await schedules('luis').personalFor('sales')).deliveries).toHaveLength(1);
    // The dashboard's editors manage the deliveries they schedule, not a reader's own.
    expect((await schedules('marta').forDashboard('sales')).schedules).toEqual([]);
    expect((await schedules('luis').personal()).map((d) => [d.dashboard, d.title])).toEqual([['sales', 'Sales']]);
  });

  it('takes the filters of a view, a relative period only', async () => {
    const views = await boards('luis').viewsOf('sales');
    const view = await views.save({ name: 'Last week', query: 'period=last_7_days' });
    const fixed = await views.save({ name: 'A fixed range', query: 'period=2026-11-01..2026-11-30' });
    expect((await schedules('luis').createPersonal('sales', { ...daily, view: view.id })).filters).toEqual({ period: 'last_7_days' });
    // A fixed range never moves: the dashboard's default instead.
    expect((await schedules('luis').createPersonal('sales', { ...daily, view: fixed.id })).filters).toEqual({});
    await expect(schedules('luis').createPersonal('sales', { ...daily, view: '00000000-0000-0000-0000-000000000000' })).rejects.toThrow(/no such view/);
  });

  it('takes a view’s number range and what-if parameter, each kept within its limits', async () => {
    const doc = sampleDashboard();
    doc.filters = [
      ...doc.filters,
      { name: 'amount', type: 'number_range', label: 'Amount', min: 0, max: 100 } as never,
      { name: 'growth', type: 'parameter', label: 'Growth', default: 5, min: 0, max: 30 } as never,
    ];
    const saved = await boards('marta').save({ name: 'ranges', doc, source: 'web' });
    await boards('marta').publish('ranges', 'team', saved.version);
    const views = await boards('luis').viewsOf('ranges');
    const view = await views.save({ name: 'Big ones', query: 'amount.from=40&amount.to=500&growth=12' });
    const own = await schedules('luis').createPersonal('ranges', { ...daily, view: view.id });
    expect(own.filters).toEqual({ 'amount.from': '40', 'amount.to': '100', growth: '12' });
    // Given straight: { from, to } for a range, a number for a parameter.
    const made = await schedules('marta').create('ranges', { ...daily, recipients: ['marta@demo.com'], filters: { amount: { to: 20 }, growth: 50 } });
    expect(made.filters).toEqual({ 'amount.to': '20', growth: '30' });
    await expect(schedules('marta').create('ranges', { ...daily, recipients: ['marta@demo.com'], filters: { amount: { below: 3 } } })).rejects.toThrow(/takes \{ from, to \}/);
    await expect(schedules('marta').create('ranges', { ...daily, recipients: ['marta@demo.com'], filters: { growth: 'lots' } })).rejects.toThrow(/takes a number/);
    // Out of the way of the sending below.
    await schedules('luis').remove(own.id);
    await schedules('marta').remove(made.id);
  });

  it(`keeps to ${MAX_PERSONAL_PER_DASHBOARD} per person and dashboard, apart from the dashboard's own`, async () => {
    await expect(schedules('luis').createPersonal('sales', daily)).rejects.toThrow(/3 times already/);
    expect((await schedules('luis').personalFor('sales')).can_create).toBe(false);
    // Another person has their own.
    await schedules('ana').createPersonal('sales', daily);
  });

  it('is sent to the person only, read as them, and stops when they no longer see it', async () => {
    const [mine] = (await schedules('luis').personalFor('sales')).deliveries;
    outbox.length = 0;
    const sent = await runDueSchedules(world.services, mailer, at(mine!.next_run_at));
    expect(sent.sent).toBeGreaterThanOrEqual(1);
    expect(new Set(outbox.map((m) => m.to))).toEqual(new Set(['luis@demo.com', 'ana@demo.com']));
    // Published for its owner only: Luis no longer sees it; his deliveries pause, saying why.
    const draft = await boards('marta').get('sales', 'draft');
    await boards('marta').publish('sales', 'private', draft.draft_version);
    await runDueSchedules(world.services, mailer, at(new Date(Date.now() + 2 * 86_400_000).toISOString()));
    const [row] = await world.db.query<{ paused: boolean; last_error: string | null }>('SELECT paused, last_error FROM dashboard_schedules WHERE id = $1', [mine!.id]);
    expect(row).toMatchObject({ paused: true, last_error: 'no_access' });
    await boards('marta').publish('sales', 'team', draft.draft_version);
  });

  it('is changed and stopped by the person only, and never sent to anyone else', async () => {
    const [mine] = (await schedules('luis').personalFor('sales')).deliveries;
    await expect(schedules('luis').update(mine!.id, { recipients: ['ana@demo.com'] })).rejects.toThrow(/to you only/);
    expect(await schedules('luis').update(mine!.id, { hour: 9, paused: false })).toMatchObject({ hour: 9, paused: false });
    await expect(schedules('marta').remove(mine!.id)).rejects.toThrow(/no such delivery/);
    expect(await schedules('luis').remove(mine!.id)).toMatchObject({ dashboard: 'sales' });
    expect((await schedules('luis').personalFor('sales')).deliveries).toHaveLength(2);
  });

  it('is the page, as when it was made: no data files nor summary when changed', async () => {
    const [mine] = (await schedules('luis').personalFor('sales')).deliveries;
    const changed = await schedules('luis').update(mine!.id, { attach_csv: true, summary: true });
    expect(changed).toMatchObject({ attach_csv: false, summary: false });
    const [row] = await world.db.query<{ attach_csv: boolean; summary: boolean; data_format: string | null }>('SELECT attach_csv, summary, data_format FROM dashboard_schedules WHERE id = $1', [mine!.id]);
    expect(row).toEqual({ attach_csv: false, summary: false, data_format: null });
  });

  it('is stopped by the person even once they no longer see the dashboard', async () => {
    const [mine] = (await schedules('luis').personalFor('sales')).deliveries;
    const [anas] = (await schedules('ana').personalFor('sales')).deliveries;
    const draft = await boards('marta').get('sales', 'draft');
    await boards('marta').publish('sales', 'private', draft.draft_version);
    try {
      // Listed in Security, it is theirs to stop.
      expect((await schedules('luis').personal()).map((d) => d.id)).toContain(mine!.id);
      expect(await schedules('luis').remove(mine!.id)).toEqual({ id: mine!.id, dashboard: 'sales' });
      // Nobody else's own delivery, though.
      await expect(schedules('luis').remove(anas!.id)).rejects.toThrow();
    } finally {
      await boards('marta').publish('sales', 'team', draft.draft_version);
    }
  });

  it(`keeps to ${MAX_PERSONAL_PER_PERSON} per person across the team’s dashboards, and the form says so`, async () => {
    const [mine] = (await schedules('luis').personalFor('sales')).deliveries;
    const [draft] = await world.db.query<{ id: string }>("SELECT id FROM dashboards WHERE slug = 'draft-only'");
    // Copies of his on another dashboard of the team, up to the limit.
    await world.db.query(
      `INSERT INTO dashboard_schedules
         SELECT (jsonb_populate_record(NULL::dashboard_schedules, to_jsonb(s) || jsonb_build_object('id', gen_random_uuid(), 'dashboard_id', $2::uuid))).*
           FROM dashboard_schedules s, generate_series(1, $3) WHERE s.id = $1`,
      [mine!.id, draft!.id, MAX_PERSONAL_PER_PERSON],
    );
    try {
      const ranges = await schedules('luis').personalFor('ranges');
      expect(ranges.deliveries).toEqual([]);
      expect(ranges.can_create).toBe(false);
      await expect(schedules('luis').createPersonal('ranges', daily)).rejects.toMatchObject({ code: 'schedule.too_many_personal' });
    } finally {
      await world.db.query('DELETE FROM dashboard_schedules WHERE dashboard_id = $1', [draft!.id]);
    }
  });
});
