import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createToken } from '../src/admin.js';
import { authenticate, type Principal } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { DashboardDoc } from '../src/dashboards/validate.js';
import type { Mailer, MailMessage } from '../src/mail.js';
import { checkCondition, pageFigures, parseCondition, type AlertCondition, type FigureRef } from '../src/schedules/alerts.js';
import { runDueSchedules, Schedules } from '../src/schedules/service.js';
import { createEvent } from '../src/team-events.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, type World } from './helpers.js';

/**
 * Watching a dashboard (FEAT-5): a figure that moved by more than a share against its previous period, a value
 * unusual for its series (against the median of its earlier points, on the same weekday when there are enough), and
 * a watch over the page's figures that tells in one message only what moved. Plain arithmetic, no model; every check
 * is kept for the alert's strip, and the team's calendar is said next to the day that moved.
 */

const region = { locale: 'en', currency: 'EUR' };

/** Days from a date, written as a page's x. */
const day = (start: string, n: number) => new Date(Date.parse(`${start}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A daily series: its values from a first day, one per day. */
const series = (values: number[], start = '2026-10-01') => ({
  columns: [{ name: 'day', type: 'Date' }, { name: 'orders' }],
  rows: values.map((v, i) => [day(start, i), v]),
});

const trend: FigureRef = { source: 'daily', column: 'orders', aggregate: 'last', label: 'Orders', format: 'int', order: 'day' };
const total: FigureRef = { source: 'totals', column: 'revenue', aggregate: 'first', label: 'Revenue', format: 'num', order: null, compare: 'revenue_prev' };
const totals = (now: number, before: number) => ({ columns: [{ name: 'revenue' }, { name: 'revenue_prev' }], rows: [[now, before]] });

const pageDoc = {
  title: 'Shop',
  data: { daily: { dataset: 'daily' }, totals: { dataset: 'totals' } },
  html: `<section data-block="A"><div class="kpis">
    <pt-kpi label="Revenue" data="totals" value="revenue" compare="revenue_prev" format="num"></pt-kpi>
    <pt-kpi label="Margin" data="totals" value="revenue" format="num"></pt-kpi>
    <pt-sparkline label="Orders" data="daily" x="day" y="orders" format="int"></pt-sparkline>
  </div></section>`,
} as unknown as DashboardDoc;

/** Thirty days between 95 and 105, then the last one. */
const quiet = (last: number) => [...Array.from({ length: 30 }, (_, i) => 100 + ((i * 7) % 11) - 5), last];

describe('the conditions', () => {
  it('are read from a request, and refused on figures that cannot carry them', () => {
    expect(pageFigures(pageDoc).map((f) => [f.label, f.order, f.compare ?? null])).toEqual([
      ['Revenue', null, 'revenue_prev'],
      ['Margin', null, null],
      ['Orders', 'day', null],
    ]);
    expect(parseCondition(pageDoc, { kind: 'change', figure: total, percent: 15 })).toMatchObject({ kind: 'change', direction: 'either', percent: 15, recovery: true });
    expect(parseCondition(pageDoc, { kind: 'unusual', figure: trend })).toMatchObject({ kind: 'unusual', sensitivity: 'low', by: 'auto' });
    const margin = pageFigures(pageDoc)[1]!;
    const code = (input: unknown) => {
      try {
        parseCondition(pageDoc, input);
        return null;
      } catch (err) {
        return (err as { code?: string }).code;
      }
    };
    expect(code({ kind: 'unusual', figure: total })).toBe('schedule.not_a_series');
    expect(code({ kind: 'change', figure: margin, percent: 10 })).toBe('schedule.no_previous');
    expect(code({ kind: 'change', figure: total, percent: 0 })).toBe('schedule.bad_percent');
    expect(code({ kind: 'watch', figures: [] })).toBe('schedule.watch_figures');
    expect(code({ kind: 'watch', figures: [total, margin] })).toBe('schedule.no_previous');
    expect(code({ kind: 'unusual', figure: trend, sensitivity: 'extreme' })).toBe('schedule.bad_condition');
  });

  it('a change against the previous period, or the point before, that way', () => {
    const c = (direction: string, percent: number, ref: FigureRef = total) => parseCondition(pageDoc, { kind: 'change', figure: ref, direction, percent })!;
    const data = { totals: totals(120, 100) };
    const up = checkCondition(c('up', 20), data, region);
    expect(up).toMatchObject({ holds: true, limit: '20.0%' });
    expect(up.findings).toEqual([expect.objectContaining({ kind: 'change', fired: true, latest: '120', previous: '100', change: '▲ 20.0%', against: 'previous' })]);
    expect(checkCondition(c('down', 10), data, region).holds).toBe(false);
    expect(checkCondition(c('either', 25), data, region).holds).toBe(false);
    // From nothing, any move counts: written as what it went from and to.
    expect(checkCondition(c('up', 50), { totals: totals(5, 0) }, region).findings![0]).toMatchObject({ fired: true, change: '0 → 5' });
    // A series: its last point against the one before.
    const point = checkCondition(c('down', 30, trend), { daily: series([100, 100, 60]) }, region);
    expect(point.findings![0]).toMatchObject({ fired: true, against: 'point', at: '2026-10-03', change: '▼ 40.0%' });
    // No previous value: it cannot be told.
    expect(checkCondition(c('up', 10, trend), { daily: series([100]) }, region).holds).toBeNull();
  });

  it('an unusual value, against the median of the earlier points and how much they stray', () => {
    const unusual = (sensitivity = 'low', by = 'all') => parseCondition(pageDoc, { kind: 'unusual', figure: trend, sensitivity, by })!;
    const fired = checkCondition(unusual(), { daily: series(quiet(160)) }, region);
    expect(fired.holds).toBe(true);
    expect(fired.findings![0]).toMatchObject({ kind: 'unusual', fired: true, latest: '160', usual: '100', at: '2026-10-31', weekday: false });
    expect(fired.findings![0]!.range).toEqual({ low: expect.any(String), high: expect.any(String) });
    expect(checkCondition(unusual(), { daily: series(quiet(104)) }, region).holds).toBe(false);
    // More sensitive, a smaller move counts.
    expect(checkCondition(unusual('low'), { daily: series(quiet(115)) }, region).holds).toBe(false);
    expect(checkCondition(unusual('medium'), { daily: series(quiet(115)) }, region).holds).toBe(false);
    expect(checkCondition(unusual('high'), { daily: series(quiet(115)) }, region).holds).toBe(true);
    // Too short a history: quiet, and said.
    const short = checkCondition(unusual(), { daily: series([100, 101, 99, 300]) }, region);
    expect(short).toMatchObject({ holds: false });
    expect(short.findings![0]).toMatchObject({ problem: 'too_few_points', points: 3 });
  });

  it('a weekly rhythm is not unusual: weekends are compared with weekends when there are enough', () => {
    // Ten weeks: 100 on weekdays, 20 on Saturdays and Sundays; the last day is a Saturday (2026-12-12) at 22.
    const values: number[] = Array.from({ length: 70 }, (_, i) => ([0, 6].includes(new Date(Date.parse(day('2026-10-04', i))).getUTCDay()) ? 20 : 100));
    values[values.length - 1] = 22;
    const data = { daily: series(values, '2026-10-04') };
    expect(data.daily.rows.at(-1)![0]).toBe('2026-12-12');
    const as = (by: string, sensitivity = 'low') => checkCondition(parseCondition(pageDoc, { kind: 'unusual', figure: trend, by, sensitivity })!, data, region);
    // Against every day, a Saturday looks low to the most sensitive check.
    expect(as('all', 'high').holds).toBe(true);
    const auto = as('auto');
    expect(auto.holds).toBe(false);
    expect(auto.findings![0]).toMatchObject({ weekday: true, usual: '20' });
    expect(as('weekday').holds).toBe(false);
  });

  it('a watch tells only what moved, and holds when one did', () => {
    const watch = parseCondition(pageDoc, { kind: 'watch', figures: [trend, total], percent: 30 })!;
    const calm = checkCondition(watch, { daily: series(quiet(101)), totals: totals(110, 100) }, region);
    expect(calm.holds).toBe(false);
    expect(calm.findings!.map((f) => [f.kind, f.fired])).toEqual([
      ['unusual', false],
      ['change', false],
    ]);
    const moved = checkCondition(watch, { daily: series(quiet(101)), totals: totals(50, 100) }, region);
    expect(moved.holds).toBe(true);
    expect(moved.findings!.filter((f) => f.fired).map((f) => f.figure)).toEqual([1]);
    // None of its figures could be read: it cannot be told.
    expect(checkCondition(watch, {}, region).holds).toBeNull();
  });
});

describe('a watched dashboard', () => {
  let world: World;
  let rows: () => unknown[][] = () => [];
  let marta: Principal;
  const outbox: MailMessage[] = [];
  const mailer: Mailer = { send: async (m) => void outbox.push(m) };
  const runNext = async (id: string) => {
    const [row] = await world.db.query<{ next_run_at: Date }>('SELECT next_run_at FROM dashboard_schedules WHERE id = $1', [id]);
    return runDueSchedules(world.services, mailer, new Date(new Date(row!.next_run_at).getTime() + 60_000));
  };

  beforeAll(async () => {
    world = await buildWorld({ rows: () => rows() });
    marta = (await authenticate(world.db, (await createToken(world.db, { team: 'demo/spain', email: 'ana@demo.com' })).token))!;
    await new Workspace(world.services, marta).saveDataset(DATASET);
    const boards = new Dashboards(world.services, marta);
    const doc = {
      title: 'Campaigns',
      data: { sales: { dataset: DATASET.name } },
      // The stand-in database answers two columns, campaign and sales: here, a day and its orders.
      html: '<section data-block="A"><div class="kpis"><pt-sparkline label="Daily orders" data="sales" x="campaign" y="sales" format="int"></pt-sparkline></div></section>',
    };
    const saved = await boards.save({ name: 'campaigns', doc, source: 'web' });
    await boards.publish('campaigns', 'team', saved.version);
  });

  afterAll(async () => {
    await world?.files.closeAll();
    await world?.db.close();
  });

  const daily = (values: number[]) => () => values.map((v, i) => [day('2026-10-01', i), v]);

  it('tells in one message what moved, with the team’s calendar for that day, and keeps each check', async () => {
    rows = daily(quiet(101));
    const page = await new Schedules(world.services, marta, mailer).forDashboard('campaigns');
    const figures = page.figures as FigureRef[];
    expect(figures.map((f) => f.label)).toEqual(['Daily orders']);
    const s = await new Schedules(world.services, marta, mailer).create('campaigns', {
      frequency: 'daily',
      hour: 7,
      filters: {},
      recipients: ['ana@demo.com'],
      condition: { kind: 'watch', figures, percent: 30 } satisfies Partial<AlertCondition>,
    });
    outbox.length = 0;
    await runNext(s.id);
    expect(outbox).toEqual([]);

    rows = daily(quiet(190));
    await createEvent(world.db, marta, { day: '2026-10-31', label: 'Black Friday', kind: 'campaign' });
    await runNext(s.id);
    expect(outbox).toHaveLength(1);
    const mail = outbox[0]!;
    expect(mail.subject).toBe('⚠ A figure watched moved (1 watched) · Campaigns');
    expect(mail.text).toContain("Daily orders: 190 on 2026-10-31 (usually 100, between");
    expect(mail.text).toContain("The team's calendar: Black Friday");

    const [view] = (await new Schedules(world.services, marta, mailer).forDashboard('campaigns')).schedules;
    expect(view!.alert!.history.map((h) => h.holds)).toEqual([false, true]);
    expect(view!.alert!.check!.findings![0]).toMatchObject({ fired: true, events: ['Black Friday'] });
  });
});
