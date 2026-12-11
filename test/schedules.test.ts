import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createToken, createUser, removeMember, setMember } from '../src/admin.js';
import { authenticate, type Principal } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { DashboardDoc } from '../src/dashboards/validate.js';
import type { Mailer, MailMessage } from '../src/mail.js';
import { paperFor, type PdfPage, type PageRenderer } from '../src/render.js';
import { figuresOf } from '../src/schedules/figures.js';
import { deliveryMail, periodText } from '../src/schedules/mail.js';
import { MAX_ATTACHED_BYTES, MAX_SCHEDULES_PER_DASHBOARD, runDueSchedules, Schedules } from '../src/schedules/service.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, sampleDashboard, type World } from './helpers.js';

/**
 * Scheduled delivery by email: who schedules it and who gets it, what the
 * email says, sending each one once, and what stops a delivery.
 *
 * Team demo/spain: Ana (lead), Luis (viewer), Marta (editor) and Pablo (editor).
 */

let world: World;
const who: Record<string, Principal> = {};
const outbox: MailMessage[] = [];
const mailer: Mailer = { send: async (m) => void outbox.push(m) };
const schedules = (name: string, m: Mailer | null = mailer) => new Schedules(world.services, who[name]!, m ?? undefined);
const boards = (name: string) => new Dashboards(world.services, who[name]!);
const at = (iso: string | null) => new Date(new Date(iso!).getTime() + 60_000);
/** Runs now the queued attempts of deliveries that reached nobody, rather than minutes later; claims nothing new. */
const retryNow = async (m: Mailer) => {
  await world.db.query("UPDATE jobs SET run_after = now() WHERE kind = 'delivery' AND state = 'queued'");
  return runDueSchedules(world.services, m, new Date(0));
};

const lastOf = async (id: string) =>
  (await world.db.query<{ paused: boolean; last_status: string | null; last_error: string | null; next_run_at: Date }>('SELECT paused, last_status, last_error, next_run_at FROM dashboard_schedules WHERE id = $1', [id]))[0]!;

beforeAll(async () => {
  world = await buildWorld();
  for (const [email, name] of [
    ['marta@demo.com', 'Marta'],
    ['pablo@demo.com', 'Pablo'],
  ] as const) {
    await createUser(world.db, { email, name });
    await setMember(world.db, { team: 'demo/spain', email, role: 'editor' });
  }
  for (const [key, email] of [
    ['ana', 'ana@demo.com'],
    ['luis', 'luis@demo.com'],
    ['marta', 'marta@demo.com'],
    ['pablo', 'pablo@demo.com'],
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

const weekly = { frequency: 'weekly', weekday: 1, hour: 8, filters: { period: 'last_7_days' }, recipients: ['ana@demo.com', 'luis@demo.com'], attach_csv: true };

describe('scheduling a delivery', () => {
  it('is for people who edit the published dashboard, with email set up', async () => {
    await expect(schedules('luis').forDashboard('sales')).rejects.toThrow(/Only people who edit "sales"/);
    await expect(schedules('luis').create('sales', weekly)).rejects.toThrow(/Only people who edit/);
    await expect(schedules('marta', null).create('sales', weekly)).rejects.toThrow(/Email is not set up/);
    await expect(schedules('marta').create('draft-only', weekly)).rejects.toThrow(/Publish "draft-only" first/);
    const page = await schedules('marta').forDashboard('sales');
    expect(page).toMatchObject({ mail: true, published: true, can_create: true, time_zone: 'Europe/Madrid', schedules: [] });
    expect(page.audience.map((m) => m.email).sort()).toEqual(['ana@demo.com', 'luis@demo.com', 'marta@demo.com', 'pablo@demo.com']);
    expect(page.filters).toEqual([{ name: 'period', label: 'Period', type: 'date_range', default: 'last_30_days' }]);
    expect((await schedules('marta', null).forDashboard('sales')).can_create).toBe(false);
  });

  it('goes only to members who can see it, with a relative period', async () => {
    // Eva is in another team: outside this one, where the organization approves no domain.
    await expect(schedules('marta').create('sales', { ...weekly, recipients: ['eva@demo.com'] })).rejects.toThrow(/outside the team: eva@demo.com/);
    await expect(schedules('marta').create('sales', { ...weekly, recipients: [] })).rejects.toThrow(/recipients must list/);
    await expect(schedules('marta').create('sales', { ...weekly, filters: { period: 'custom' } })).rejects.toThrow(/period of "period" must be one of/);
    await expect(schedules('marta').create('sales', { ...weekly, filters: { region: 'north' } })).rejects.toThrow(/no filter "region"/);
    await expect(schedules('marta').create('sales', { ...weekly, weekday: 9 })).rejects.toThrow(/weekday must be/);
  });

  it('is saved with its next time in the team’s time zone', async () => {
    const s = await schedules('marta').create('sales', weekly);
    expect(s).toMatchObject({ frequency: 'weekly', weekday: 1, hour: 8, filters: { period: 'last_7_days' }, attach_csv: true, paused: false, mine: true, can_change: true });
    expect(s.recipients.map((r) => r.email)).toEqual(['ana@demo.com', 'luis@demo.com']);
    // A Monday at 8:00 in Madrid.
    const next = new Date(s.next_run_at!);
    expect(next.getUTCDay()).toBe(1);
    expect(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' }).format(next)).toBe('08:00');
  });
});

describe('sending', () => {
  it('sends the published dashboard to each person on their own, once, and moves to the next week', async () => {
    const [s] = (await schedules('marta').forDashboard('sales')).schedules;
    outbox.length = 0;
    const now = at(s!.next_run_at);
    // Two processes look at once: one claims it.
    const [a, b] = await Promise.all([runDueSchedules(world.services, mailer, now), runDueSchedules(world.services, mailer, now)]);
    expect(a.sent + b.sent).toBe(1);
    expect(outbox.map((m) => m.to).sort()).toEqual(['ana@demo.com', 'luis@demo.com']);
    const mail = outbox[0]!;
    expect(mail.subject).toBe('Sales · Last 7 days');
    // The figure, worked out as the page does: the sum of 0, 10… 60.
    expect(mail.text).toContain('Sales: 210');
    expect(mail.text).toContain('http://127.0.0.1:4000/d/sales?period=last_7_days');
    expect(mail.text).toContain('Every Monday at 08:00 (Europe/Madrid), because Marta scheduled it in Spain.');
    expect(mail.html).toContain('href="http://127.0.0.1:4000/d/sales?period=last_7_days"');
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments![0]!.filename).toMatch(/^sales.*\.csv$/);
    expect(mail.attachments![0]!.content).toContain('campaign_6');
    const last = await lastOf(s!.id);
    expect(last).toMatchObject({ last_status: 'sent', last_error: null, paused: false });
    expect(new Date(last.next_run_at).getTime() - new Date(s!.next_run_at!).getTime()).toBe(7 * 86_400_000);
    // Nothing more is due.
    expect(await runDueSchedules(world.services, mailer, now)).toEqual({ sent: 0, failed: 0 });
  });

  it('leaves out people who no longer see it', async () => {
    const [s] = (await schedules('marta').forDashboard('sales')).schedules;
    // Published again for Marta only: Ana is a lead, but a private dashboard is only its owner's.
    const draft = await boards('marta').get('sales', 'draft');
    await boards('marta').publish('sales', 'private', draft.draft_version);
    outbox.length = 0;
    expect(await runDueSchedules(world.services, mailer, at(s!.next_run_at))).toEqual({ sent: 0, failed: 1 });
    expect(await lastOf(s!.id)).toMatchObject({ last_status: 'failed', last_error: 'no_recipients', paused: false });
    expect(outbox).toEqual([]);
    await boards('marta').publish('sales', 'team', draft.draft_version);
  });

  it('tries again when the mail server refuses it, and records it after the third time', async () => {
    const [s] = (await schedules('marta').forDashboard('sales')).schedules;
    const before = await lastOf(s!.id);
    const broken: Mailer = { send: () => Promise.reject(new Error('550 relay denied')) };
    // Nothing reached anyone: nothing is recorded yet, and it is tried again in 10 minutes.
    expect(await runDueSchedules(world.services, broken, at(s!.next_run_at))).toEqual({ sent: 0, failed: 0 });
    expect(await lastOf(s!.id)).toMatchObject({ last_status: before.last_status, last_error: before.last_error });
    const [again] = await world.db.query<{ payload: { attempt: number }; wait: number }>(
      "SELECT payload, extract(epoch FROM run_after - now())::int AS wait FROM jobs WHERE kind = 'delivery' AND subject_id = $1 AND state = 'queued'",
      [s!.id],
    );
    expect(again!.payload).toEqual({ attempt: 2 });
    expect(again!.wait).toBeGreaterThan(9 * 60);
    // The server is back by then: it goes out.
    outbox.length = 0;
    expect(await retryNow(mailer)).toEqual({ sent: 1, failed: 0 });
    expect(outbox.length).toBeGreaterThan(0);
    expect(await lastOf(s!.id)).toMatchObject({ last_status: 'sent' });
    // Refused three times in a row: a failure.
    const [next] = (await schedules('marta').forDashboard('sales')).schedules;
    expect(await runDueSchedules(world.services, broken, at(next!.next_run_at))).toEqual({ sent: 0, failed: 0 });
    expect(await retryNow(broken)).toEqual({ sent: 0, failed: 0 });
    expect(await retryNow(broken)).toEqual({ sent: 0, failed: 1 });
    expect(await lastOf(s!.id)).toMatchObject({ last_status: 'failed', last_error: 'send_failed' });
    expect(await world.db.query("SELECT 1 FROM jobs WHERE kind = 'delivery' AND subject_id = $1 AND state = 'queued'", [s!.id])).toEqual([]);
  });
});

describe('changing a delivery', () => {
  it('is for whoever scheduled it, the dashboard’s owner and the team’s leads', async () => {
    const [s] = (await schedules('marta').forDashboard('sales')).schedules;
    expect((await schedules('pablo').forDashboard('sales')).schedules[0]).toMatchObject({ mine: false, can_change: false });
    await expect(schedules('pablo').update(s!.id, { hour: 9 })).rejects.toThrow(/Only whoever scheduled this delivery/);
    await expect(schedules('pablo').remove(s!.id)).rejects.toThrow(/Only whoever scheduled/);
    await expect(schedules('luis').update(s!.id, { hour: 9 })).rejects.toThrow(/no such delivery/);
    const changed = await schedules('ana').update(s!.id, { frequency: 'daily', hour: 18, recipients: ['pablo@demo.com'] });
    expect(changed).toMatchObject({ frequency: 'daily', weekday: null, hour: 18, mine: false, can_change: true });
    expect(changed.recipients.map((r) => r.email)).toEqual(['pablo@demo.com']);
    expect(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' }).format(new Date(changed.next_run_at!))).toBe('18:00');
  });

  it('pauses and starts again from now', async () => {
    const [s] = (await schedules('marta').forDashboard('sales')).schedules;
    const paused = await schedules('marta').update(s!.id, { paused: true });
    expect(paused.paused).toBe(true);
    expect(await runDueSchedules(world.services, mailer, at(s!.next_run_at))).toEqual({ sent: 0, failed: 0 });
    const resumed = await schedules('marta').update(s!.id, { paused: false });
    expect(resumed).toMatchObject({ paused: false, last_error: null });
    expect(new Date(resumed.next_run_at!).getTime()).toBeGreaterThan(Date.now());
  });

  it('stops when whoever scheduled it leaves the team', async () => {
    const [s] = (await schedules('marta').forDashboard('sales')).schedules;
    await removeMember(world.db, { team: 'demo/spain', email: 'marta@demo.com' });
    expect(await lastOf(s!.id)).toMatchObject({ paused: true, last_status: 'failed', last_error: 'owner_left' });
    await setMember(world.db, { team: 'demo/spain', email: 'marta@demo.com', role: 'editor' });
    const removed = await schedules('ana').remove(s!.id);
    expect(removed.dashboard).toBe('sales');
    expect((await schedules('ana').forDashboard('sales')).schedules).toEqual([]);
  });
});

describe('a test', () => {
  it('goes to the person asking only, marked as a test, a few times in a row at most', async () => {
    const s = await schedules('pablo').create('sales', { frequency: 'daily', hour: 7, recipients: ['ana@demo.com'] });
    outbox.length = 0;
    expect(await schedules('pablo').test(s.id)).toEqual({ sent: true, to: 'pablo@demo.com' });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: 'pablo@demo.com', subject: '[Test] Sales · Last 30 days' });
    expect(outbox[0]!.attachments).toEqual([]);
    for (let i = 0; i < 4; i++) await schedules('pablo').test(s.id);
    await expect(schedules('pablo').test(s.id)).rejects.toThrow(/several tests in a row/);
  });
});

describe('the dashboard as a PDF', () => {
  const printed: PdfPage[] = [];
  let ready = true;
  let fails = false;
  /** How large the printed PDF is; a few bytes unless a test asks for more. */
  let pdfBytes = 0;
  /** Stands for the browser (pdf.test.ts prints with a real one): it keeps what it was asked to print. */
  const browser: PageRenderer = {
    available: async () => ready,
    pdf: async (page) => {
      printed.push(page);
      if (fails) throw new Error('The page could not be drawn');
      return pdfBytes ? Buffer.alloc(pdfBytes, 0x25) : Buffer.from('%PDF-1.7 printed');
    },
    screenshot: async () => {
      throw new Error('Not here');
    },
    close: async () => undefined,
  };
  const printing = (name: string) => new Schedules(world.services, who[name]!, mailer, browser);
  const withPdf = async () => (await printing('pablo').forDashboard('sales')).schedules.find((x) => x.attach_pdf)!;

  beforeAll(async () => {
    // Deliveries of the tests above would be due at the same time.
    await world.db.query('DELETE FROM dashboard_schedules');
  });

  it('is offered only where a browser starts there, and asked for only there', async () => {
    expect((await schedules('pablo').forDashboard('sales')).pdf).toBe(false);
    ready = false;
    expect((await printing('pablo').forDashboard('sales')).pdf).toBe(false);
    await expect(printing('pablo').create('sales', { ...weekly, attach_pdf: true })).rejects.toThrow(/cannot make PDF files/);
    ready = true;
    expect((await printing('pablo').forDashboard('sales')).pdf).toBe(true);
  });

  it('is printed once and goes with every email, before the CSV', async () => {
    const s = await printing('pablo').create('sales', { ...weekly, attach_pdf: true });
    expect(s).toMatchObject({ attach_pdf: true, attach_csv: true });
    printed.length = 0;
    outbox.length = 0;
    expect(await runDueSchedules(world.services, mailer, at(s.next_run_at), browser)).toEqual({ sent: 1, failed: 0 });
    expect(printed).toHaveLength(1);
    const page = printed[0]!;
    // The published page as the frame draws it, its data with the delivery's period, and words around it.
    expect(page.html).toContain('<pt-kpi');
    expect(page.data['sales']).toMatchObject({ truncated: false });
    expect(page.filters['period']).toMatchObject({ preset: 'last_7_days' });
    expect(page.heading).toEqual({ title: 'Sales', lines: [expect.stringMatching(/^Last 7 days · /), expect.stringMatching(/^Data as of /)] });
    expect(page.footer).toBe('Sales · Spain');
    expect(page.paper).toBe(paperFor(page.locale));
    expect(outbox.map((m) => m.to).sort()).toEqual(['ana@demo.com', 'luis@demo.com']);
    for (const m of outbox) {
      expect(m.attachments!.map((a) => a.contentType)).toEqual(['application/pdf', 'text/csv; charset=utf-8']);
      expect(m.attachments![0]!.filename).toMatch(/^sales-\d{4}-\d{2}-\d{2}\.pdf$/);
      expect(m.text).toContain('The dashboard is attached as PDF, and its data as CSV.');
    }
    expect(await lastOf(s.id)).toMatchObject({ last_status: 'sent', last_error: null });
  });

  it('that cannot be made leaves the emails going without it, and says so', async () => {
    fails = true;
    const s = await withPdf();
    outbox.length = 0;
    expect(await runDueSchedules(world.services, mailer, at(s.next_run_at), browser)).toEqual({ sent: 1, failed: 0 });
    expect(outbox).toHaveLength(2);
    expect(outbox[0]!.attachments!.map((a) => a.contentType)).toEqual(['text/csv; charset=utf-8']);
    expect(outbox[0]!.text).toContain('The data is attached as CSV.');
    expect(await lastOf(s.id)).toMatchObject({ last_status: 'sent', last_error: 'pdf_failed' });
    // A test tells the person asking.
    expect(await printing('ana').test(s.id)).toEqual({ sent: true, to: 'ana@demo.com', pdf_failed: true });
    fails = false;
  });

  it('stays asked for when the browser goes, and can be dropped then', async () => {
    ready = false;
    const s = await withPdf();
    const changed = await printing('pablo').update(s.id, { hour: 9 });
    expect(changed.attach_pdf).toBe(true);
    // A server with no browser at all sends it without the PDF.
    expect(await runDueSchedules(world.services, mailer, at(changed.next_run_at))).toEqual({ sent: 1, failed: 0 });
    expect(await lastOf(s.id)).toMatchObject({ last_status: 'sent', last_error: 'pdf_failed' });
    expect((await printing('pablo').update(s.id, { attach_pdf: false })).attach_pdf).toBe(false);
    await expect(printing('pablo').update(s.id, { attach_pdf: true })).rejects.toThrow(/cannot make PDF files/);
    ready = true;
  });

  it('counts in what one email carries: a data file past it is left out, and the email says so', async () => {
    const s = await printing('pablo').create('sales', { ...weekly, hour: 11, attach_pdf: true });
    pdfBytes = MAX_ATTACHED_BYTES - 100;
    try {
      outbox.length = 0;
      expect(await runDueSchedules(world.services, mailer, at(s.next_run_at), browser)).toEqual({ sent: 1, failed: 0 });
      expect(outbox).toHaveLength(2);
      for (const m of outbox) {
        expect(m.attachments!.map((a) => a.contentType)).toEqual(['application/pdf']);
        expect(m.text).toContain('The dashboard is attached as PDF. One data file was left out: with the rest, the email would have been too large.');
      }
    } finally {
      pdfBytes = 0;
      await printing('pablo').remove(s.id);
    }
  });

  it('are named after the team’s day, not the server’s', async () => {
    const s = await printing('pablo').create('sales', { ...weekly, hour: 12, attach_pdf: true });
    // The tests sent above count against a few in a row, in the database's time.
    await world.db.query('DELETE FROM rate_limits');
    // 23:30 in UTC is 00:30 the next day in Madrid.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-09T23:30:00Z') });
    try {
      outbox.length = 0;
      expect(await printing('pablo').test(s.id)).toMatchObject({ sent: true });
      expect(outbox[0]!.attachments!.map((a) => a.filename)).toEqual(['sales-2027-03-10.pdf', expect.stringMatching(/2027-03-10\.csv$/)]);
    } finally {
      vi.useRealTimers();
      await printing('pablo').remove(s.id);
    }
  });
});

describe('the key figures of an email', () => {
  const doc = (html: string, more: Partial<DashboardDoc> = {}) => ({ title: 'T', html, ...more }) as DashboardDoc;
  const table = (columns: string[], rows: unknown[][]) => ({ columns: columns.map((name) => ({ name })), rows });
  const region = { locale: 'en-US', currency: 'EUR' };

  it('are worked out and formatted as on the page, with their change', () => {
    const figures = figuresOf(
      doc(`<div class="kpis">
        <pt-kpi label="Revenue" data="t" value="revenue" format="money" compare="previous" better="up"></pt-kpi>
        <pt-kpi label="Cost per lead {{x.y}}" data="t" value="cpl" format="dec2" compare="previous_cpl" better="down"></pt-kpi>
        <pt-sparkline label="Orders" data="days" x="day" y="orders"></pt-sparkline>
        <pt-kpi label="Missing" data="nope" value="x"></pt-kpi>
      </div>`),
      { t: table(['revenue', 'previous', 'cpl', 'previous_cpl'], [[1200, 1000, 4.1, 4]]), days: { columns: [{ name: 'day', type: 'Date' }, { name: 'orders', type: 'Int64' }], rows: [['2026-12-02', 30], ['2026-12-01', 20]] } },
      region,
    );
    expect(figures).toEqual([
      { label: 'Revenue', value: '€1,200.00', change: { text: '▲ 20.0%', tone: 'good', against: 'previous' }, failed: false },
      // Under 5 % stays grey.
      { label: 'Cost per lead', value: '4.10', change: { text: '▲ 2.5%', tone: 'flat', against: 'previous' }, failed: false },
      // In the order of the days: from 20 to 30.
      { label: 'Orders', value: '30', change: { text: '▲ 50.0%', tone: 'flat', against: 'first' }, failed: false },
      { label: 'Missing', value: '–', change: null, failed: true },
    ]);
  });

  it('leave out other tabs and repeated parts, and do not add up currencies', () => {
    const figures = figuresOf(
      doc(
        `<section data-tab="main"><pt-kpi label="Here" data="t" value="n"></pt-kpi>
           <div data-each="r in t"><pt-kpi label="Loop" data="t" value="n"></pt-kpi></div></section>
         <section data-tab="other"><pt-kpi label="Elsewhere" data="t" value="n"></pt-kpi></section>
         <pt-kpi label="Money" data="m" value="amount" aggregate="sum" format="money:currency"></pt-kpi>`,
        { tabs: [{ id: 'main', label: 'Main' }, { id: 'other', label: 'Other' }] },
      ),
      { t: table(['n'], [[5]]), m: table(['amount', 'currency'], [[1, 'EUR'], [2, 'USD']]) },
      region,
    );
    expect(figures.map((f) => [f.label, f.value, f.mixed ?? false])).toEqual([
      ['Here', '5', false],
      ['Money', '', true],
    ]);
  });

  it('write a rate’s change in points when the page does, in the reader’s language', () => {
    const figures = figuresOf(
      doc(`<pt-kpi label="Conversion" data="t" value="rate" format="pct" compare="before" change="points" better="up"></pt-kpi>
        <pt-kpi label="From nothing" data="t" value="rate" format="pct" compare="zero" change="points" better="up"></pt-kpi>
        <pt-kpi label="Share" data="t" value="share" format="ratio" compare="share_before" change="points" better="down"></pt-kpi>
        <pt-kpi label="Amount" data="t" value="rate" format="num" compare="before" change="points"></pt-kpi>
        <pt-sparkline label="Rate" data="days" x="day" y="rate" format="pct" change="points"></pt-sparkline>`),
      {
        t: table(['rate', 'before', 'zero', 'share', 'share_before'], [[9.8, 8.5, 0, 0.098, 0.085]]),
        days: table(['day', 'rate'], [['2026-12-01', 8.5], ['2026-12-02', 9.8]]),
      },
      region,
    );
    expect(figures.map((f) => f.change)).toEqual([
      // 8.5 % → 9.8 %: +1.3 points, not +15.3 %; coloured as 15 % of what it was is.
      { text: '▲ 1.3', tone: 'good', against: 'previous', points: true },
      // From 0 too, as on the page.
      { text: '▲ 9.8', tone: 'good', against: 'previous', points: true },
      // A ratio's points are its hundredths.
      { text: '▲ 1.3', tone: 'bad', against: 'previous', points: true },
      // Points of an amount mean nothing: a share, as without it.
      { text: '▲ 15.3%', tone: 'flat', against: 'previous' },
      { text: '▲ 1.3', tone: 'flat', against: 'first', points: true },
    ]);
    const mail = (language: 'en' | 'es') =>
      deliveryMail(
        { title: 'Funnel', periods: [], loadedAt: new Date('2026-12-02T08:00:00Z'), figures: figures.slice(0, 1), url: 'https://x/d/funnel', scheduledBy: 'Ana', team: 'Spain', to: 'a@x.com', when: { frequency: 'daily', hour: 8, weekday: null }, timeZone: 'UTC', attachments: [], summary: null, test: false, outside: false, stopUrl: null } as never,
        { locale: 'en-US', timeZone: 'UTC', language },
      ).text;
    expect(mail('en')).toContain('▲ 1.3 pts ✓ vs previous period');
    expect(mail('es')).toContain('▲ 1.3 p. p. ✓ vs periodo anterior');
  });

  it('order a trend by its column’s kind, as the page does, with rows without a value last', () => {
    const typed = (columns: [string, string][], rows: unknown[][]) => ({ columns: columns.map(([name, type]) => ({ name, type })), rows });
    const figures = figuresOf(
      doc(`<pt-sparkline label="By date" data="d" x="day" y="n"></pt-sparkline><pt-sparkline label="By week" data="w" x="week" y="n"></pt-sparkline>`),
      {
        // A date column with an empty day: the page puts it last, so the trend ends at 40.
        d: typed([['day', 'Date'], ['n', 'Int64']], [['2026-12-02', 30], [null, 40], ['2026-12-01', 20]]),
        // Week numbers as text: the page keeps them as they came.
        w: typed([['week', 'String'], ['n', 'Int64']], [['10', 50], ['9', 25]]),
      },
      region,
    );
    expect(figures.map((f) => [f.value, f.change?.text])).toEqual([
      ['40', '▲ 100.0%'],
      ['25', '▼ 50.0%'],
    ]);
  });

  it('add up only the rows the figure’s where lets through, as the page does', () => {
    const figures = figuresOf(
      doc('<pt-kpi label="Leads" data="t" value="leads" aggregate="sum" where="is_total == 0"></pt-kpi><pt-kpi label="All" data="t" value="leads" aggregate="sum"></pt-kpi>'),
      { t: table(['brand', 'is_total', 'leads'], [['', 1, 120], ['A', 0, 80], ['B', 0, 40]]) },
      region,
    );
    expect(figures.map((f) => [f.label, f.value])).toEqual([
      ['Leads', '120'],
      ['All', '240'],
    ]);
  });

  it('read in Spanish for a Spanish team, with what the page shows escaped', () => {
    const mail = deliveryMail(
      {
        to: 'a@b.c',
        title: 'Ventas <Q4>',
        team: 'España',
        url: 'http://x/d/v',
        periods: [{ label: 'Periodo', preset: 'last_month', range: { preset: 'last_month', from: '2026-11-01', to: '2026-11-30', previous_from: '', previous_to: '' } }],
        figures: [{ label: 'Total', value: '', change: null, failed: false, mixed: true }],
        loadedAt: new Date('2026-12-01T07:00:00Z'),
        scheduledBy: 'Ana',
        when: { frequency: 'monthly', weekday: null, month_day: 1, hour: 8 },
        timeZone: 'Europe/Madrid',
        failedSources: 1,
        attachments: [],
        test: false,
      },
      { locale: 'es-ES', timeZone: 'Europe/Madrid' },
    );
    expect(mail.subject).toBe('Ventas <Q4> · El mes pasado');
    expect(mail.text).toContain('El mes pasado · 1 nov 2026 – 30 nov 2026');
    expect(mail.text).toContain('Total: Varias monedas');
    expect(mail.text).toContain('Una fuente de datos no se pudo leer');
    expect(mail.text).toContain('El día 1 de cada mes a las 08:00 (Europe/Madrid), porque Ana lo programó en España.');
    expect(mail.html).toContain('Ventas &lt;Q4&gt;');
    expect(mail.html).not.toContain('<Q4>');
  });
});

describe('the period of an email', () => {
  it('is named, or for a custom range its dates alone', () => {
    const l = { locale: 'en-US', timeZone: 'UTC' };
    const range = (preset: 'custom' | 'last_month') => ({ label: 'Period', preset, range: { preset, from: '2026-11-01', to: '2026-11-30', previous_from: '', previous_to: '' } }) as never;
    expect(periodText(range('last_month'), l)).toBe('Last month · Nov 1, 2026 – Nov 30, 2026');
    expect(periodText(range('custom'), l)).toBe('Nov 1, 2026 – Nov 30, 2026');
    expect(periodText(range('custom'), { ...l, language: 'es' })).not.toMatch(/custom/);
  });
});

describe('many due at once', () => {
  it('go out side by side, not one after another', async () => {
    const made = [
      await schedules('marta').create('sales', { ...weekly, recipients: ['marta@demo.com'] }),
      await schedules('marta').create('sales', { ...weekly, hour: 9, recipients: ['marta@demo.com'] }),
    ];
    const due = new Date(Date.now() - 60_000);
    await world.db.query('UPDATE dashboard_schedules SET next_run_at = $2 WHERE id = ANY($1::uuid[])', [made.map((m) => m.id), due]);
    // A mail server that takes a while: one after another, the second would wait for the first.
    let sending = 0;
    let most = 0;
    const slow: Mailer = {
      send: async () => {
        sending++;
        most = Math.max(most, sending);
        await new Promise((r) => setTimeout(r, 500));
        sending--;
      },
    };
    expect(await runDueSchedules(world.services, slow, new Date())).toEqual({ sent: 2, failed: 0 });
    expect(most).toBe(2);
    for (const m of made) await schedules('marta').remove(m.id);
  });
});

describe('the deliveries of a dashboard', () => {
  beforeAll(async () => {
    await world.db.query('DELETE FROM dashboard_schedules');
  });

  it(`are ${MAX_SCHEDULES_PER_DASHBOARD} at most, and the form says so before the server does`, async () => {
    for (let hour = 0; hour < MAX_SCHEDULES_PER_DASHBOARD; hour++) await schedules('marta').create('sales', { ...weekly, hour });
    expect((await schedules('marta').forDashboard('sales')).can_create).toBe(false);
    await expect(schedules('marta').create('sales', weekly)).rejects.toMatchObject({ code: 'schedule.too_many' });
    // Someone's own deliveries count apart.
    expect((await schedules('luis').createPersonal('sales', { frequency: 'daily', hour: 7 })).mine).toBe(true);
  });
});
