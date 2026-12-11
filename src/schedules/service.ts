import { randomBytes, randomUUID } from 'node:crypto';
import { log } from '../log.js';
import { audit } from '../audit.js';
import { principalFor, type Principal } from '../auth.js';
import type { Db } from '../db.js';
import { numberNodes } from '../dashboards/nodes.js';
import { Dashboards, MAX_SEARCH, sameJson, type FilterState, type FilterValues } from '../dashboards/service.js';
import type { DashboardDoc } from '../dashboards/validate.js';
import { UserError } from '../errors.js';
import { csvFileName, dataFileName, toCsv } from '../shared/csv.js';
import { enqueue, requeueStale, runDueJobs, runNextJob, type JobHandler } from '../jobs.js';
import { Limiter } from '../limiter.js';
import { chosenLanguages, type MailAttachment, type Mailer, type MailMessage } from '../mail.js';
import type { McpServices } from '../mcp.js';
import { paperFor, type PageRenderer } from '../render.js';
import { DATE_PRESETS, todayIn, type DatePreset, type DateRange } from '../shared/template.js';
import { numberRange, parameterValue } from '../shared/parameter.js';
import { investigationStopLink } from '../investigations/service.js';
import { teamRegion } from '../workspace.js';
import { recordRun, sendNotice } from '../scheduled.js';
import { writeSummary } from './summary.js';
import { resolveModel } from '../ai/registry.js';
import type { ModelCall } from '../ai/agent.js';
import { toLanguage, type Language } from '../shared/languages.js';
import type { Lane } from '../connectors/types.js';
import { channelsAllowed, listChannels, postToChannel, teamChannelIds, type ChannelNotice } from '../channels.js';
import { alertEvent, checkCondition, conditionSources, figureColumns, figuresIn, pageFigures, parseCondition, type AlertCondition, type Check } from './alerts.js';
import { listEvents } from '../team-events.js';
import type { CheckMark } from '../shared/api/schedules.js';
import { figuresOf } from './figures.js';
import { deliveryMail, deliveryNotice, pdfText, type AlertMail } from './mail.js';
import { deliveryDomains, domainOf, isEmail } from './outside.js';
import { nextRun, parseWhen, type Frequency, type When } from './when.js';
import type { ScheduleError } from '../shared/api/schedules.js';
export type { ScheduleError } from '../shared/api/schedules.js';

/**
 * Scheduled delivery of a dashboard by email. A delivery sends the published
 * version on a schedule (when.ts), with relative filters, to members of the
 * team who can see that version, and to addresses outside the team in the
 * domains the organization approves (outside.ts). Every email has a link to
 * stop receiving it. It reads the data as the person who
 * scheduled it: it stops when they leave the team or can no longer edit the
 * dashboard. Each run is claimed by moving next_run_at in one statement, so
 * with several server processes only one sends it. The email may carry the
 * dashboard as a PDF (printed on the server, see pdf.ts) and its data as CSV.
 *
 * A delivery with a condition is an alert (alerts.ts): at its time the
 * condition is checked, and the email goes only when what it found calls for
 * one. It may be checked every hour.
 */

export const MAX_SCHEDULES_PER_DASHBOARD = 10;
/** Deliveries one person sends to themselves of one dashboard, and of all the team's: apart from the dashboard's ten. */
export const MAX_PERSONAL_PER_DASHBOARD = 3;
export const MAX_PERSONAL_PER_PERSON = 20;
export const MAX_RECIPIENTS = 50;
/** Of them, addresses outside the team. */
export const MAX_OUTSIDE = 20;
/** CSV attached to one email, together. Beyond it the rest is left out. */
export const MAX_ATTACHED_BYTES = 5 * 1024 * 1024;
/** A PDF larger than this is left out of the email, which says so through the delivery's last error. */
export const MAX_PDF_BYTES = 8 * 1024 * 1024;
/** Tests a person sends to themselves. */
const TEST_BRAKE = new Limiter('schedule-test', 5, 10 * 60_000);
/** Presets a delivery may use: relative ones, so each email covers its own period. */
const RELATIVE_PRESETS = DATE_PRESETS.filter((p) => p !== 'custom');

interface ScheduleRow {
  id: string;
  /** Sent to the person who made it only ("Send it to me"). */
  personal: boolean;
  /** It starts with what changed, in words (summary.ts). */
  summary: boolean;
  dashboard_id: string;
  slug: string;
  team_id: string;
  created_by: string;
  created_by_name: string;
  frequency: Frequency;
  weekday: number | null;
  month_day: number | null;
  hour: number;
  filters: FilterValues;
  attach_csv: boolean;
  /** The format its data goes in: null for CSV, or a plugin's. */
  data_format: string | null;
  attach_pdf: boolean;
  paused: boolean;
  next_run_at: Date | string;
  last_run_at: Date | string | null;
  last_status: 'sent' | 'failed' | 'checked' | null;
  last_error: string | null;
  /** Null for a plain delivery. */
  condition: AlertCondition | null;
  alert_state: 'ok' | 'firing' | null;
  alert_since: Date | string | null;
  alert_check: Check | null;
  alert_sent_at: Date | string | null;
  /** Addresses (lower case) whose people stopped receiving it with their link: never added to it again. */
  stopped_by: string[];
}

const SELECT = `SELECT s.*, d.slug, d.team_id, u.name AS created_by_name
                  FROM dashboard_schedules s
                  JOIN dashboards d ON d.id = s.dashboard_id
                  JOIN users u ON u.id = s.created_by`;

const whenOf = (r: ScheduleRow): When => ({ frequency: r.frequency, weekday: r.weekday, month_day: r.month_day, hour: r.hour });
const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());

/** The key of a person's link to stop receiving a delivery. */
const stopKey = () => randomBytes(24).toString('base64url');

/** Who a delivery goes to: members of the team (by user) and addresses outside it. */
interface Recipients {
  members: string[];
  outside: string[];
}

/** One email of a delivery: its address, the key of its link to stop it, and whether it goes outside the team. */
interface Addressee {
  email: string;
  stop: string | null;
  outside: boolean;
}

/**
 * Saves who a delivery goes to. People who stay keep their link to stop it;
 * those who go lose it.
 */
async function saveRecipients(tx: Db, id: string, people: Recipients) {
  await tx.query('DELETE FROM dashboard_schedule_recipients WHERE schedule_id = $1 AND NOT (user_id = ANY($2::uuid[]))', [id, people.members]);
  for (const user of people.members) {
    await tx.query('INSERT INTO dashboard_schedule_recipients (schedule_id, user_id, token) VALUES ($1, $2, $3) ON CONFLICT (schedule_id, user_id) DO NOTHING', [id, user, stopKey()]);
  }
  await tx.query('DELETE FROM dashboard_schedule_guests WHERE schedule_id = $1 AND NOT (email = ANY($2::text[]))', [id, people.outside]);
  for (const email of people.outside) {
    await tx.query('INSERT INTO dashboard_schedule_guests (schedule_id, email, token) VALUES ($1, $2, $3) ON CONFLICT (schedule_id, email) DO NOTHING', [id, email, stopKey()]);
  }
}

/** The input of a delivery from a request: every field optional when changing one. */
export interface ScheduleInput {
  frequency?: unknown;
  weekday?: unknown;
  month_day?: unknown;
  hour?: unknown;
  filters?: unknown;
  recipients?: unknown;
  attach_csv?: unknown;
  /** The format of the attached data: csv (or null), or one a plugin adds. */
  data_format?: unknown;
  attach_pdf?: unknown;
  paused?: unknown;
  /** An alert's condition (alerts.ts); null for a plain delivery. */
  condition?: unknown;
  /** The team's channels it is also posted to (Slack, Teams, a webhook), by id. */
  channels?: unknown;
  /** Start with what changed, in words, written by the assistant from the figures. */
  summary?: unknown;
}

/** The filters a delivery sets: a relative period for each date filter, values for list filters. */
function parseFilters(doc: DashboardDoc, input: unknown): FilterValues {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new UserError('filters must be an object of filter names and values.', 'invalid', 'schedule.bad_filters');
  const out: FilterValues = {};
  for (const [name, value] of Object.entries(input)) {
    const f = (doc.filters ?? []).find((x) => x.name === name);
    if (!f) throw new UserError(`This dashboard has no filter "${name}".`, 'invalid', 'schedule.bad_filter', { p1: name });
    if (f.type === 'date_range') {
      if (typeof value !== 'string' || !(RELATIVE_PRESETS as readonly string[]).includes(value)) {
        throw new UserError(`The period of "${name}" must be one of: ${RELATIVE_PRESETS.join(', ')}.`, 'invalid', 'schedule.bad_period', { p1: name });
      }
      out[name] = value;
    } else if (f.type === 'search') {
      if (typeof value !== 'string' || value.length > MAX_SEARCH) {
        throw new UserError(`"${name}" takes a text of at most ${MAX_SEARCH} characters.`, 'invalid', 'schedule.bad_filter', { p1: name });
      }
      if (value.trim()) out[name] = value.trim();
    } else if (f.type === 'number_range') {
      // { from, to }: each end a number, or left out when open.
      const ends = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
      const bad = (v: unknown) => v !== undefined && v !== null && (typeof v !== 'number' || !Number.isFinite(v));
      if (!ends || Object.keys(ends).some((k) => k !== 'from' && k !== 'to') || bad(ends['from']) || bad(ends['to'])) {
        throw new UserError(`"${name}" takes { from, to }, each a number or left out.`, 'invalid', 'schedule.bad_filter', { p1: name });
      }
      const range = numberRange(f, ends['from'] == null ? undefined : String(ends['from']), ends['to'] == null ? undefined : String(ends['to']));
      if (range.from !== null) out[`${name}.from`] = String(range.from);
      if (range.to !== null) out[`${name}.to`] = String(range.to);
    } else if (f.type === 'parameter') {
      // A what-if number: the delivery draws the page with it, kept between the parameter's min and max.
      if ((typeof value !== 'number' && typeof value !== 'string') || !Number.isFinite(Number(value)) || String(value).trim() === '') {
        throw new UserError(`"${name}" takes a number.`, 'invalid', 'schedule.bad_filter', { p1: name });
      }
      out[name] = String(parameterValue(f, String(value)));
    } else {
      const list = typeof value === 'string' ? [value] : value;
      if (!Array.isArray(list) || list.length > 50 || !list.every((v) => typeof v === 'string' && v.length <= 200)) {
        throw new UserError(`"${name}" takes a list of at most 50 values.`, 'invalid', 'schedule.bad_filter', { p1: name });
      }
      if (list.length) out[name] = list as string[];
    }
  }
  return out;
}

/**
 * A saved view's filters (an address's query) as a delivery's: a date filter
 * keeps a relative period only (a fixed range would never move), a list its
 * values, a search its text; what the page has no filter for is left out.
 */
function viewFilters(doc: DashboardDoc, query: string): Record<string, string | string[] | { from?: number; to?: number }> {
  const params = new URLSearchParams(query);
  const out: Record<string, string | string[] | { from?: number; to?: number }> = {};
  for (const f of doc.filters ?? []) {
    if (f.type === 'number_range') {
      const range = numberRange(f, params.get(`${f.name}.from`) ?? undefined, params.get(`${f.name}.to`) ?? undefined);
      if (range.from !== null || range.to !== null) out[f.name] = { ...(range.from !== null ? { from: range.from } : {}), ...(range.to !== null ? { to: range.to } : {}) };
      continue;
    }
    const values = params.getAll(f.name);
    if (!values.length) continue;
    if (f.type === 'date_range') {
      if ((RELATIVE_PRESETS as readonly string[]).includes(values[0]!)) out[f.name] = values[0]!;
    } else if (f.type === 'search') out[f.name] = values[0]!;
    else if (f.type === 'parameter') out[f.name] = String(parameterValue(f, values[0]));
    else out[f.name] = values.filter(Boolean);
  }
  return out;
}

/** The period each date filter covered: the delivery's preset, or the filter's default, as resolved. */
export function periodsOf(doc: DashboardDoc, resolved: Record<string, FilterState>) {
  const out: { label: string; preset: DatePreset; range: DateRange }[] = [];
  for (const f of doc.filters ?? []) {
    const range = f.type === 'date_range' ? resolved[f.name] : undefined;
    if (range && typeof range === 'object' && !Array.isArray(range) && 'preset' in range) out.push({ label: f.label ?? f.name, preset: range.preset, range });
  }
  return out;
}

/**
 * The published dashboard and its data, read as `runAs` with a delivery's
 * filters: the first tab's sources, and an alert's wherever they are. Fresh
 * to send (an email at 8:00 is about the data at 8:00, not a result kept from
 * earlier), from the cache to look at it while setting one.
 */
async function readPublished(
  services: McpServices,
  runAs: Principal,
  slug: string,
  filters: FilterValues,
  options: { fresh: boolean; also?: string[]; only?: string[]; lane?: Lane },
) {
  const dashboards = new Dashboards(services, runAs, options.lane ? { lane: options.lane } : {});
  const page = await dashboards.get(slug, 'published');
  const result = await dashboards.data(slug, 'published', filters, undefined, options);
  // Numbers and money as the page shows them: the team's format, the dashboard's currency.
  const region = await dashboards.regionOf(page.doc);
  return { dashboards, page, result, region, money: { locale: region.locale, currency: page.doc.currency ?? region.currency } };
}
type Published = Awaited<ReturnType<typeof readPublished>>;

/** The names of a dashboard's data sources, for an alert's figures without a label. */
const sourceNames = (doc: DashboardDoc) => Object.fromEntries(Object.entries(doc.data ?? {}).map(([name, e]) => [name, e.label ?? name]));

/**
 * The emails of one delivery, read as `runAs`: one per person, so nobody sees
 * who else gets it. The PDF is printed once and goes to all of them; when it
 * cannot be made, the emails go without it.
 */
async function compose(
  services: McpServices,
  runAs: Principal,
  read: Published,
  input: {
    slug: string;
    filters: FilterValues;
    attachCsv: boolean;
    dataFormat?: string | null;
    attachPdf: boolean;
    when: When;
    scheduledBy: string;
    test: boolean;
    alert?: AlertMail;
    /** Start with what changed, in words (summary.ts); model replaces the organization's in tests. */
    summary?: { model?: ((apiKey: string) => ModelCall) | undefined } | null;
    /** It is also posted to channels: their notice is in the team's language, which then needs its summary too. */
    channels: boolean;
  },
  to: Addressee[],
  pdf: PageRenderer | undefined,
): Promise<{ messages: MailMessage[]; failedSources: number; pdfFailed: boolean; notice: ChannelNotice }> {
  const { dashboards, page, result, region } = read;
  const sources = Object.entries(result.data);
  const failedSources = sources.filter(([, s]) => 'error' in s).length;
  const periods = periodsOf(page.doc, result.filters);
  const loadedAt = new Date(result.loaded_at);
  // The day in the team's time zone: a delivery at 00:30 in Madrid is named after that day, not the one before in UTC.
  const today = todayIn(region.timeZone);
  const attachments: MailAttachment[] = [];
  let pdfFailed = false;
  if (input.attachPdf) {
    try {
      if (!pdf || !(await pdf.available())) throw new Error('no browser to print with');
      // With tabs, the first one: the data read above is its data.
      const tab = page.doc.tabs?.[0];
      const words = pdfText({ title: page.doc.title, team: runAs.teamName, periods, loadedAt, timeZone: region.timeZone }, region, tab?.label);
      const file = await pdf.pdf({
        html: numberNodes(page.doc.html),
        plugins: await dashboards.pluginScripts(),
        data: result.data,
        filters: result.filters,
        tab: tab?.id,
        locale: region.locale,
        currency: region.currency,
        look: page.doc.look,
        design: (await dashboards.designOf(page.doc))?.tokens ?? null,
        components: await dashboards.ownComponentsCode('published'),
        assets: await dashboards.assetsOf(page.name, page.doc.html),
        page: await dashboards.pageOf(page.doc),
        ...words,
        paper: paperFor(region.locale),
        // Nobody waits for it: it never takes the place a person printing a page would need.
        lane: 'background',
      });
      if (file.length > MAX_PDF_BYTES) throw new Error(`the PDF has ${file.length} bytes`);
      attachments.push({ filename: `${input.slug}-${today}.pdf`, content: file, contentType: 'application/pdf' });
    } catch (err) {
      log.error('schedules', 'The PDF of a delivery could not be drawn', err);
      pdfFailed = true;
    }
  }
  // The PDF counts in what one email may carry: mail servers refuse the whole message past their limit.
  let bytes = attachments.reduce((n, a) => n + (typeof a.content === 'string' ? Buffer.byteLength(a.content) : a.content.length), 0);
  let filesLeftOut = 0;
  if (input.attachCsv) {
    // A plugin's format when it still runs here; else CSV, so the data still arrives.
    const format = input.dataFormat ? services.serverPlugins?.format(input.dataFormat) : undefined;
    for (const [source, s] of sources) {
      if ('error' in s) continue;
      const label = page.doc.data?.[source]?.label ?? source;
      let file: MailAttachment | null = null;
      if (format) {
        try {
          const content = Buffer.from(await services.serverPlugins!.write(format.id, { title: label, columns: s.columns, rows: s.rows, locale: region.locale }));
          file = { filename: dataFileName(format.extension, input.slug, label, today), content, contentType: format.contentType };
        } catch (err) {
          log.error('schedules', 'The data file of a delivery could not be written', err, { format: format.id });
        }
      }
      file ??= { filename: csvFileName(input.slug, label, today), content: toCsv(s.columns, s.rows, region.locale), contentType: 'text/csv; charset=utf-8' };
      const size = typeof file.content === 'string' ? Buffer.byteLength(file.content) : file.content.length;
      // Past what one email carries, the file is left out, and the email says so.
      if (bytes + size > MAX_ATTACHED_BYTES) {
        filesLeftOut++;
        continue;
      }
      bytes += size;
      attachments.push(file);
    }
  }
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(input.filters)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(name, v);
  }
  const base = services.publicUrl.replace(/\/+$/, '');
  const url = `${base}/d/${encodeURIComponent(input.slug)}${query.size ? `?${query.toString()}` : ''}`;
  const content = {
    title: page.doc.title,
    team: runAs.teamName,
    url,
    periods,
    figures: figuresOf(page.doc, result.data, region),
    loadedAt,
    scheduledBy: input.scheduledBy,
    when: input.when,
    timeZone: region.timeZone,
    failedSources,
    attachments,
    filesLeftOut,
    // The data's format in words, when a plugin's wrote it: a file that fell back to CSV says CSV.
    ...(attachments.some((a) => a.contentType !== 'application/pdf' && !a.contentType.startsWith('text/csv')) && input.dataFormat
      ? { dataFormat: services.serverPlugins?.format(input.dataFormat)?.title }
      : {}),
    test: input.test,
    alert: input.alert ?? null,
  };
  const languages = await chosenLanguages(services.db, to.map((r) => r.email));
  // The team's language: its channels', and a recipient's who chose none.
  const teamLanguage = toLanguage(region.locale.slice(0, 2)) ?? 'en';
  // What changed, in words: written once per language read, each checked against the figures (each is a paid call:
  // the team's language only when a channel or someone reads it).
  const summaries = new Map<Language, string | null>();
  if (input.summary) {
    const read = [...(input.channels ? [teamLanguage] : []), ...to.map((r) => languages.get(r.email.toLowerCase()) ?? teamLanguage)];
    for (const language of new Set<Language>(read)) {
      const facts = deliveryNotice(content, { locale: region.locale, timeZone: region.timeZone, language });
      summaries.set(
        language,
        await writeSummary(services, {
          organizationId: runAs.organizationId,
          teamId: runAs.teamId,
          userId: runAs.userId,
          language,
          input: { title: content.title, periods: facts.lines.slice(0, periods.length), figures: facts.figures, ...(input.alert ? { alert: facts.lines.slice(periods.length + 1) } : {}) },
          model: input.summary.model,
        }),
      );
    }
  }
  const messages = to.map((r) => {
    const language = languages.get(r.email.toLowerCase()) ?? teamLanguage;
    return deliveryMail(
      { ...content, summary: summaries.get(language) ?? null, to: r.email, outside: r.outside, stopUrl: r.stop ? `${base}/unsubscribe/${r.stop}` : null },
      { locale: region.locale, timeZone: region.timeZone, language: languages.get(r.email.toLowerCase()) },
    );
  });
  // What a channel gets: the same words, in the team's language, without the files.
  const notice = {
    ...deliveryNotice({ ...content, summary: summaries.get(teamLanguage) ?? null }, { locale: region.locale, timeZone: region.timeZone, language: teamLanguage }),
    team: `${runAs.organizationSlug}/${runAs.teamSlug}`,
    team_name: runAs.teamName,
    dashboard: input.slug,
  };
  return { messages, failedSources, pdfFailed, notice };
}

export class Schedules {
  readonly #s: McpServices;
  readonly #who: Principal;
  readonly #mailer: Mailer | undefined;
  readonly #pdf: PageRenderer | undefined;

  constructor(services: McpServices, who: Principal, mailer?: Mailer, pdf?: PageRenderer) {
    this.#s = services;
    this.#who = who;
    this.#mailer = mailer;
    this.#pdf = pdf;
  }

  /** Whether this installation prints PDF files: a browser starts on the server. */
  async #canPrint(): Promise<boolean> {
    return Boolean(this.#pdf) && (await this.#pdf!.available());
  }

  /** Whether a delivery carries the PDF: asking for it where none can be made is refused, keeping it is not. */
  async #attachPdf(input: unknown, before: boolean): Promise<boolean> {
    const wanted = input === undefined ? before : input === true;
    if (wanted && !before && !(await this.#canPrint())) {
      throw new UserError('This installation cannot make PDF files: it needs a Chromium browser on the server (PDF_BROWSER).', 'invalid', 'schedule.no_pdf');
    }
    return wanted;
  }

  #dashboards() {
    return new Dashboards(this.#s, this.#who);
  }

  async #rows(dashboardId: string): Promise<ScheduleRow[]> {
    return this.#s.db.query<ScheduleRow>(`${SELECT} WHERE s.dashboard_id = $1 ORDER BY s.created_at`, [dashboardId]);
  }

  /** Who each delivery goes to: members by name, and addresses outside the team. */
  async #peopleOf(
    ids: string[],
  ): Promise<Map<string, { members: { email: string; name: string }[]; outside: string[]; channels: { id: string; name: string; kind: string }[]; history: CheckMark[] }>> {
    const out = new Map(
      ids.map((id) => [id, { members: [] as { email: string; name: string }[], outside: [] as string[], channels: [] as { id: string; name: string; kind: string }[], history: [] as CheckMark[] }]),
    );
    if (!ids.length) return out;
    // The team's channels it is also posted to.
    const channels = await this.#s.db.query<{ schedule_id: string; id: string; name: string; kind: string }>(
      `SELECT l.schedule_id, c.id, c.name, c.kind FROM dashboard_schedule_channels l JOIN team_channels c ON c.id = l.channel_id
        WHERE l.schedule_id = ANY($1::uuid[]) ORDER BY lower(c.name)`,
      [ids],
    );
    for (const c of channels) out.get(c.schedule_id)!.channels.push({ id: c.id, name: c.name, kind: c.kind });
    const rows = await this.#s.db.query<{ schedule_id: string; email: string; name: string }>(
      `SELECT r.schedule_id, u.email, u.name FROM dashboard_schedule_recipients r JOIN users u ON u.id = r.user_id
        WHERE r.schedule_id = ANY($1::uuid[]) ORDER BY lower(u.name), u.email`,
      [ids],
    );
    for (const r of rows) out.get(r.schedule_id)!.members.push({ email: r.email, name: r.name });
    const guests = await this.#s.db.query<{ schedule_id: string; email: string }>(
      'SELECT schedule_id, email FROM dashboard_schedule_guests WHERE schedule_id = ANY($1::uuid[]) ORDER BY email',
      [ids],
    );
    for (const g of guests) out.get(g.schedule_id)!.outside.push(g.email);
    // An alert's latest checks, oldest first: the strip beside it.
    const checks = await this.#s.db.query<{ schedule_id: string; checked_at: Date | string; holds: boolean | null }>(
      `SELECT schedule_id, checked_at, holds FROM (
         SELECT schedule_id, checked_at, holds, row_number() OVER (PARTITION BY schedule_id ORDER BY checked_at DESC) AS n
           FROM schedule_checks WHERE schedule_id = ANY($1::uuid[])) c
        WHERE n <= $2 ORDER BY checked_at`,
      [ids, CHECKS_SHOWN],
    );
    for (const c of checks) out.get(c.schedule_id)!.history.push({ at: iso(c.checked_at)!, holds: c.holds });
    return out;
  }

  #view(
    r: ScheduleRow,
    people: { members: { email: string; name: string }[]; outside: string[]; channels?: { id: string; name: string; kind: string }[]; history?: CheckMark[] },
    manageAll: boolean,
    domains: string[],
  ) {
    const mine = r.created_by === this.#who.userId;
    return {
      id: r.id,
      frequency: r.frequency,
      weekday: r.weekday,
      month_day: r.month_day,
      hour: r.hour,
      filters: r.filters,
      attach_csv: r.attach_csv,
      data_format: r.data_format ?? 'csv',
      attach_pdf: r.attach_pdf,
      summary: r.summary,
      paused: r.paused,
      recipients: people.members,
      // The team's channels it is also posted to.
      channels: people.channels ?? [],
      // An address whose domain the organization no longer approves is kept, and skipped while it is not.
      outside: people.outside.map((email) => ({ email, allowed: domains.includes(domainOf(email)) })),
      created_by: r.created_by_name,
      mine,
      can_change: mine || manageAll,
      next_run_at: iso(r.next_run_at),
      last_run_at: iso(r.last_run_at),
      last_status: r.last_status,
      last_error: r.last_error as ScheduleError | null,
      condition: r.condition,
      // What the last check found, when it began to, and when the alert last went out.
      alert: r.condition ? { state: r.alert_state, since: iso(r.alert_since), check: r.alert_check, sent_at: iso(r.alert_sent_at), history: people.history ?? [] } : null,
    };
  }

  /**
   * An alert's condition read from a request, and checked once against the
   * data as it is: a column its figures name must be there. A source that
   * cannot be read now is let through; each check reads it again.
   */
  async #condition(name: string, doc: DashboardDoc, input: unknown, filters: FilterValues, when: When): Promise<AlertCondition | null> {
    const condition = parseCondition(doc, input);
    if (!condition) {
      if (when.frequency === 'hourly') {
        throw new UserError('Only alerts are checked every hour; a delivery goes out once a day at most.', 'invalid', 'schedule.hourly_alerts');
      }
      return null;
    }
    const read = await readPublished(this.#s, this.#who, name, filters, { fresh: false, only: conditionSources(condition) });
    for (const ref of figuresIn(condition)) {
      const data = read.result.data[ref.source];
      if (!data || 'error' in data) continue;
      for (const column of figureColumns(ref)) {
        if (!data.columns.some((c) => c.name === column)) {
          throw new UserError(
            `The data source "${ref.source}" has no column "${column}". Its columns: ${data.columns.map((c) => c.name).join(', ')}.`,
            'invalid',
            'schedule.no_column',
            { p1: ref.source, p2: column, p3: data.columns.map((c) => c.name).join(', ') },
          );
        }
      }
    }
    return condition;
  }

  /**
   * Who may get it. Members who see the published version; a member who does
   * not is refused (the dashboard's access decides inside the team). Anyone
   * else is outside the team: their address must be in a domain the
   * organization approves.
   */
  async #recipients(name: string, input: unknown, stopped: readonly string[] = []): Promise<Recipients> {
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_RECIPIENTS || !input.every((e) => typeof e === 'string')) {
      throw new UserError(`recipients must list 1 to ${MAX_RECIPIENTS} email addresses.`, 'invalid', 'schedule.bad_recipients', { p1: MAX_RECIPIENTS });
    }
    const emails = [...new Set((input as string[]).map((e) => e.trim().toLowerCase()).filter(Boolean))];
    const wrong = emails.filter((e) => !isEmail(e));
    if (wrong.length) throw new UserError(`These are not email addresses: ${wrong.join(', ')}.`, 'invalid', 'schedule.bad_email', { p1: wrong.join(', ') });
    // Someone who stopped receiving it with their link is not put back on it by someone else.
    const left = emails.filter((e) => stopped.includes(e));
    if (left.length) {
      throw new UserError(
        `These people stopped receiving this delivery, so it is not sent to them again: ${left.join(', ')}.`,
        'invalid',
        'schedule.stopped_recipients',
        { p1: left.join(', ') },
      );
    }
    const audience = new Map((await this.#dashboards().audience(name)).map((m) => [m.email.toLowerCase(), m.user_id]));
    const rest = emails.filter((e) => !audience.has(e));
    const blocked = rest.length
      ? (
          await this.#s.db.query<{ email: string }>(
            'SELECT lower(u.email) AS email FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND lower(u.email) = ANY($2::text[])',
            [this.#who.teamId, rest],
          )
        ).map((m) => m.email)
      : [];
    if (blocked.length) {
      throw new UserError(
        `These people cannot see the published dashboard, so they cannot get it: ${blocked.join(', ')}. Publish it for them or give them access first.`,
        'invalid',
        'schedule.not_audience',
        { p1: blocked.join(', ') },
      );
    }
    if (rest.length) {
      const domains = await deliveryDomains(this.#s.db, this.#who.teamId);
      if (!domains.length) {
        throw new UserError(
          `These addresses are outside the team: ${rest.join(', ')}. Your organization sends deliveries to members only; an organization admin can approve email domains for people outside.`,
          'invalid',
          'schedule.outside_off',
          { p1: rest.join(', ') },
        );
      }
      const refused = rest.filter((e) => !domains.includes(domainOf(e)));
      if (refused.length) {
        throw new UserError(
          `These addresses are outside the team, in domains your organization does not approve: ${refused.join(', ')}. Approved: ${domains.join(', ')}.`,
          'invalid',
          'schedule.outside_domain',
          { p1: refused.join(', '), p2: domains.join(', ') },
        );
      }
      if (rest.length > MAX_OUTSIDE) {
        throw new UserError(`A delivery goes to at most ${MAX_OUTSIDE} addresses outside the team.`, 'invalid', 'schedule.too_many_outside', { p1: MAX_OUTSIDE });
      }
    }
    return { members: emails.filter((e) => audience.has(e)).map((e) => audience.get(e)!), outside: rest };
  }

  /** A dashboard's deliveries, and what is needed to schedule one: who may get it, its filters, the team's time zone. */
  async forDashboard(name: string) {
    const d = await this.#dashboards().forSchedules(name);
    if (!d.can_schedule && !d.can_manage_all) {
      throw new UserError(`Only people who edit "${name}" schedule its delivery.`, 'forbidden', 'schedule.forbidden', { p1: name });
    }
    const region = await teamRegion(this.#s, this.#who.teamId);
    const doc = d.published ? (await this.#dashboards().get(name, 'published')).doc : null;
    // Someone's own deliveries ("Send it to me") are theirs: they manage them, not the dashboard's editors.
    const rows = (await this.#rows(d.id)).filter((r) => !r.personal);
    const people = await this.#peopleOf(rows.map((r) => r.id));
    const domains = await deliveryDomains(this.#s.db, this.#who.teamId);
    return {
      mail: Boolean(this.#mailer),
      pdf: Boolean(this.#mailer) && (await this.#canPrint()),
      published: d.published,
      time_zone: region.timeZone,
      // The form offers only what the server then takes: no new one past the limit.
      can_create: d.can_schedule && d.published && Boolean(this.#mailer) && rows.length < MAX_SCHEDULES_PER_DASHBOARD,
      audience: d.published ? (await this.#dashboards().audience(name)).map(({ email, name: n }) => ({ email, name: n })) : [],
      // A what-if parameter keeps its default in a delivery, and a number range is open; or as the saved view it starts from.
      filters: (doc?.filters ?? []).filter((f) => f.type !== 'parameter' && f.type !== 'number_range').map((f) =>
        f.type === 'date_range'
          ? { name: f.name, label: f.label ?? f.name, type: f.type, default: f.default && f.default !== ('custom' as DatePreset) ? f.default : 'last_30_days' }
          : { name: f.name, label: f.label ?? f.name, type: f.type },
      ),
      presets: RELATIVE_PRESETS,
      // What an alert can watch: the page's key figures, and its data sources for any other.
      figures: doc ? pageFigures(doc) : [],
      sources: doc ? Object.entries(sourceNames(doc)).map(([n, label]) => ({ name: n, label })) : [],
      // Email domains outside the team a delivery may go to; none: members only.
      outside_domains: domains,
      // Whether a delivery can start with a summary: the organization has a model for scheduled work.
      summaries: Boolean(await resolveModel(this.#s.db, this.#s.pool.box, { organizationId: this.#who.organizationId, role: 'scheduled' })),
      // The team's channels a delivery may also go to, where its organization allows them.
      channels: (await channelsAllowed(this.#s.db, this.#who.teamId)) ? (await listChannels(this.#s.db, this.#who.teamId)).map(({ id, name, kind }) => ({ id, name, kind })) : [],
      schedules: rows.map((r) => this.#view(r, people.get(r.id)!, d.can_manage_all, domains)),
    };
  }

  /** "Send it to me": the person's own deliveries of a dashboard they read, and what making one needs. */
  async personalFor(name: string) {
    const d = await this.#dashboards().forSchedules(name);
    if (!d.can_read) throw new UserError(`Dashboard "${name}" has not been published yet.`, 'not_found', 'dashboard.not_found', { p1: name });
    const region = await teamRegion(this.#s, this.#who.teamId);
    const rows = (await this.#rows(d.id)).filter((r) => r.personal && r.created_by === this.#who.userId);
    const people = await this.#peopleOf(rows.map((r) => r.id));
    // And of every dashboard of the team: the form offers only what the server then takes.
    const [{ all }] = (await this.#s.db.query<{ all: number }>(
      'SELECT count(*)::int AS all FROM dashboard_schedules s JOIN dashboards d ON d.id = s.dashboard_id WHERE s.personal AND s.created_by = $1 AND d.team_id = $2',
      [this.#who.userId, this.#who.teamId],
    )) as [{ all: number }];
    return {
      mail: Boolean(this.#mailer),
      pdf: Boolean(this.#mailer) && (await this.#canPrint()),
      published: d.published,
      time_zone: region.timeZone,
      can_create: d.published && Boolean(this.#mailer) && rows.length < MAX_PERSONAL_PER_DASHBOARD && all < MAX_PERSONAL_PER_PERSON,
      deliveries: rows.map((r) => this.#view(r, people.get(r.id)!, false, [])),
    };
  }

  /** The deliveries the person sends to themselves, of every dashboard of the team: what Security lists to stop. */
  async personal() {
    const rows = await this.#s.db.query<ScheduleRow & { title: string }>(
      `${SELECT} WHERE s.personal AND s.created_by = $1 AND d.team_id = $2 ORDER BY d.title, s.created_at`.replace('SELECT s.*', 'SELECT s.*, d.title'),
      [this.#who.userId, this.#who.teamId],
    );
    const people = await this.#peopleOf(rows.map((r) => r.id));
    return rows.map((r) => ({ ...this.#view(r, people.get(r.id)!, false, []), dashboard: r.slug, title: r.title }));
  }

  /**
   * A delivery of the published dashboard to the person asking only, read as
   * them: anyone who sees it, readers too. Its filters are the dashboard's
   * defaults, or those of a view of theirs or shared with them.
   */
  async createPersonal(name: string, input: ScheduleInput & { view?: unknown }) {
    const dashboards = this.#dashboards();
    const d = await dashboards.forSchedules(name);
    if (!d.can_read || !d.published) throw new UserError(`Publish "${name}" first: a delivery sends the published version.`, 'invalid', 'schedule.unpublished', { p1: name });
    if (!this.#mailer) throw new UserError('Email is not set up in this installation (SMTP_URL), so nothing can be sent.', 'invalid', 'schedule.no_mail');
    const when = parseWhen(input);
    if (when.frequency === 'hourly') throw new UserError('A delivery to yourself goes at most once a day.', 'invalid', 'schedule.personal_hourly');
    const doc = (await dashboards.get(name, 'published')).doc;
    let filters: FilterValues = {};
    if (typeof input.view === 'string' && input.view) {
      const view = (await (await dashboards.viewsOf(name)).list()).find((v) => v.id === input.view);
      if (!view) throw new UserError('There is no such view of this dashboard.', 'not_found', 'view.not_found');
      filters = parseFilters(doc, viewFilters(doc, view.query));
    }
    const attachPdf = await this.#attachPdf(input.attach_pdf, false);
    const region = await teamRegion(this.#s, this.#who.teamId);
    const id = randomUUID();
    await this.#s.db.transaction(async (tx) => {
      // Counted with the person's row locked, so two at once do not pass the limits.
      await tx.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [this.#who.userId]);
      const [{ here, all }] = (await tx.query<{ here: number; all: number }>(
        `SELECT count(*) FILTER (WHERE s.dashboard_id = $2)::int AS here, count(*)::int AS all
           FROM dashboard_schedules s JOIN dashboards d ON d.id = s.dashboard_id
          WHERE s.personal AND s.created_by = $1 AND d.team_id = $3`,
        [this.#who.userId, d.id, this.#who.teamId],
      )) as [{ here: number; all: number }];
      if (here >= MAX_PERSONAL_PER_DASHBOARD) {
        throw new UserError(`You get "${name}" ${MAX_PERSONAL_PER_DASHBOARD} times already; stop one first.`, 'invalid', 'schedule.too_many_mine', { p1: name, p2: MAX_PERSONAL_PER_DASHBOARD });
      }
      if (all >= MAX_PERSONAL_PER_PERSON) {
        throw new UserError(`You get ${MAX_PERSONAL_PER_PERSON} deliveries of this team's dashboards already; stop one first.`, 'invalid', 'schedule.too_many_personal', { p1: MAX_PERSONAL_PER_PERSON });
      }
      await tx.query(
        `INSERT INTO dashboard_schedules (id, dashboard_id, created_by, frequency, weekday, month_day, hour, filters, attach_csv, attach_pdf, next_run_at, personal)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, $9, $10, true)`,
        [id, d.id, this.#who.userId, when.frequency, when.weekday, when.month_day, when.hour, JSON.stringify(filters), attachPdf, nextRun(when, region.timeZone, new Date())],
      );
      await saveRecipients(tx, id, { members: [this.#who.userId], outside: [] });
    });
    return this.#one(id);
  }

  async create(name: string, input: ScheduleInput) {
    const dashboards = this.#dashboards();
    const d = await dashboards.forSchedules(name);
    if (!d.can_schedule) throw new UserError(`Only people who edit "${name}" schedule its delivery.`, 'forbidden', 'schedule.forbidden', { p1: name });
    if (!d.published) throw new UserError(`Publish "${name}" first: a delivery sends the published version.`, 'invalid', 'schedule.unpublished', { p1: name });
    if (!this.#mailer) throw new UserError('Email is not set up in this installation (SMTP_URL), so nothing can be sent.', 'invalid', 'schedule.no_mail');
    const when = parseWhen(input);
    const doc = (await dashboards.get(name, 'published')).doc;
    const filters = parseFilters(doc, input.filters);
    const condition = await this.#condition(name, doc, input.condition, filters, when);
    const channels = await teamChannelIds(this.#s.db, this.#who.teamId, input.channels);
    // Posted to channels only, it may go to nobody by email.
    const recipients = channels.length && Array.isArray(input.recipients) && input.recipients.length === 0 ? { members: [], outside: [] } : await this.#recipients(name, input.recipients);
    const attachPdf = await this.#attachPdf(input.attach_pdf, false);
    const region = await teamRegion(this.#s, this.#who.teamId);
    const id = randomUUID();
    await this.#s.db.transaction(async (tx) => {
      // Counted inside the transaction with the dashboard's row locked, so two at once do not pass the limit.
      await tx.query('SELECT 1 FROM dashboards WHERE id = $1 FOR UPDATE', [d.id]);
      const [{ n }] = (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM dashboard_schedules WHERE dashboard_id = $1 AND NOT personal', [d.id])) as [{ n: number }];
      if (n >= MAX_SCHEDULES_PER_DASHBOARD) {
        throw new UserError(`"${name}" already has ${MAX_SCHEDULES_PER_DASHBOARD} deliveries; remove one first.`, 'invalid', 'schedule.too_many', { p1: name, p2: MAX_SCHEDULES_PER_DASHBOARD });
      }
      await tx.query(
        `INSERT INTO dashboard_schedules (id, dashboard_id, created_by, frequency, weekday, month_day, hour, filters, attach_csv, attach_pdf, next_run_at, condition, data_format, summary)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          id,
          d.id,
          this.#who.userId,
          when.frequency,
          when.weekday,
          when.month_day,
          when.hour,
          JSON.stringify(filters),
          input.attach_csv === true,
          attachPdf,
          nextRun(when, region.timeZone, new Date()),
          condition ? JSON.stringify(condition) : null,
          this.#dataFormat(input.data_format, null),
          input.summary === true,
        ],
      );
      await saveRecipients(tx, id, recipients);
      for (const channel of channels) await tx.query('INSERT INTO dashboard_schedule_channels (schedule_id, channel_id) VALUES ($1, $2)', [id, channel]);
    });
    return this.#one(id);
  }

  /** The format of a delivery's data: null for CSV, or a format a plugin adds here. */
  #dataFormat(value: unknown, current: string | null): string | null {
    if (value === undefined) return current;
    if (value === null || value === 'csv') return null;
    const formats = this.#s.serverPlugins?.formats ?? [];
    if (typeof value !== 'string' || !formats.some((f) => f.id === value)) {
      throw new UserError(`data_format must be csv${formats.map((f) => `, ${f.id}`).join('')}.`, 'invalid', 'schedule.bad_format', { p1: ['csv', ...formats.map((f) => f.id)].join(', ') });
    }
    return value;
  }

  /** A delivery of a dashboard of the team that the person asking can see, and whether they may change it. */
  async #find(id: string) {
    const rows = /^[0-9a-f-]{36}$/i.test(id) ? await this.#s.db.query<ScheduleRow>(`${SELECT} WHERE s.id = $1 AND d.team_id = $2`, [id, this.#who.teamId]) : [];
    const r = rows[0];
    if (!r) throw new UserError('There is no such delivery.', 'not_found', 'schedule.not_found');
    // Throws when the dashboard is out of their sight.
    const d = await this.#dashboards()
      .forSchedules(r.slug)
      .catch(() => {
        throw new UserError('There is no such delivery.', 'not_found', 'schedule.not_found');
      });
    const own = r.personal && r.created_by === this.#who.userId && d.can_read;
    if (!own && (r.personal || (!d.can_schedule && !d.can_manage_all))) throw new UserError('There is no such delivery.', 'not_found', 'schedule.not_found');
    return { r, d };
  }

  async #one(id: string) {
    const { r, d } = await this.#find(id);
    const domains = await deliveryDomains(this.#s.db, this.#who.teamId);
    return { ...this.#view(r, (await this.#peopleOf([r.id])).get(r.id)!, d.can_manage_all, domains), dashboard: r.slug };
  }

  async #changeable(id: string) {
    const found = await this.#find(id);
    if (found.r.created_by !== this.#who.userId && !found.d.can_manage_all) {
      throw new UserError('Only whoever scheduled this delivery, the owner of the dashboard or a lead of the team can change it.', 'forbidden', 'schedule.not_yours');
    }
    return found;
  }

  /** Changes a delivery: its schedule, filters, recipients, attachments, or pauses it. */
  async update(id: string, input: ScheduleInput) {
    const { r } = await this.#changeable(id);
    if (r.personal && (input.recipients !== undefined || input.condition !== undefined || input.channels !== undefined)) {
      throw new UserError('A delivery to yourself goes to you only, with the whole page.', 'invalid', 'schedule.personal_only');
    }
    const attachPdf = await this.#attachPdf(input.attach_pdf, r.attach_pdf);
    const timing = ['frequency', 'weekday', 'month_day', 'hour'].some((k) => input[k as keyof ScheduleInput] !== undefined);
    const when = timing ? parseWhen({ ...whenOf(r), ...input }) : whenOf(r);
    const doc = input.filters !== undefined || input.condition !== undefined || timing ? (await this.#dashboards().get(r.slug, 'published')).doc : null;
    const filters = input.filters !== undefined ? parseFilters(doc!, input.filters) : r.filters;
    // Read again where what it checks, or how often, changes: an hourly check is for alerts only.
    const condition =
      input.condition !== undefined || input.filters !== undefined || timing ? await this.#condition(r.slug, doc!, input.condition === undefined ? r.condition : input.condition, filters, when) : r.condition;
    // Checking something else starts over: the first check says how it stands. Compared as values: the database
    // keeps their keys in another order, and the same condition saved again is not a new one.
    const fresh = !sameJson(condition, r.condition) || !sameJson(filters, r.filters);
    const channels = input.channels !== undefined ? await teamChannelIds(this.#s.db, r.team_id, input.channels) : null;
    // The channels it posts to once changed: those sent, or those it has.
    const postsTo =
      channels ?? (await this.#s.db.query<{ channel_id: string }>('SELECT channel_id FROM dashboard_schedule_channels WHERE schedule_id = $1', [id])).map((c) => c.channel_id);
    const recipients =
      input.recipients !== undefined
        ? postsTo.length && Array.isArray(input.recipients) && input.recipients.length === 0
          ? { members: [], outside: [] }
          : await this.#recipients(r.slug, input.recipients, r.stopped_by)
        : null;
    // Posted to no channel, it goes by email: to someone (as when it is made).
    if (!postsTo.length && !recipients) {
      const [{ n }] = (await this.#s.db.query<{ n: number }>(
        'SELECT (SELECT count(*) FROM dashboard_schedule_recipients WHERE schedule_id = $1) + (SELECT count(*) FROM dashboard_schedule_guests WHERE schedule_id = $1) AS n',
        [id],
      )) as [{ n: number }];
      if (!Number(n)) throw new UserError('Without channels, a delivery goes to someone by email: list its recipients.', 'invalid', 'schedule.no_one');
    }
    if (input.paused !== undefined && typeof input.paused !== 'boolean') throw new UserError('paused must be true or false.', 'invalid', 'schedule.bad_paused');
    const paused = input.paused ?? r.paused;
    // A new time, or a delivery started again, counts from now: what was missed meanwhile is not sent.
    const next = timing || (r.paused && !paused) ? nextRun(when, (await teamRegion(this.#s, r.team_id)).timeZone, new Date()) : new Date(r.next_run_at);
    await this.#s.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE dashboard_schedules SET frequency = $2, weekday = $3, month_day = $4, hour = $5, filters = $6, attach_csv = $7, paused = $8, next_run_at = $9, attach_pdf = $10,
                last_error = CASE WHEN $8 THEN last_error ELSE NULL END, condition = $11, data_format = $13, summary = $14,
                alert_state = CASE WHEN $12 THEN NULL ELSE alert_state END, alert_since = CASE WHEN $12 THEN NULL ELSE alert_since END,
                alert_check = CASE WHEN $12 THEN NULL ELSE alert_check END,
                failures = CASE WHEN $15 THEN 0 ELSE failures END, noticed = CASE WHEN $15 THEN NULL ELSE noticed END
          WHERE id = $1`,
        [
          id,
          when.frequency,
          when.weekday,
          when.month_day,
          when.hour,
          JSON.stringify(filters),
          // A delivery to oneself is the page, as when it is made: no data files, no summary.
          r.personal ? false : input.attach_csv === undefined ? r.attach_csv : input.attach_csv === true,
          paused,
          next,
          attachPdf,
          condition ? JSON.stringify(condition) : null,
          fresh,
          r.personal ? null : this.#dataFormat(input.data_format, r.data_format),
          r.personal ? false : input.summary === undefined ? r.summary : input.summary === true,
          // Started again, as the team's administration does it: failures count from zero, and a later stop is told again.
          r.paused && !paused,
        ],
      );
      if (recipients) await saveRecipients(tx, id, recipients);
      if (channels) {
        await tx.query('DELETE FROM dashboard_schedule_channels WHERE schedule_id = $1', [id]);
        for (const channel of channels) await tx.query('INSERT INTO dashboard_schedule_channels (schedule_id, channel_id) VALUES ($1, $2)', [id, channel]);
      }
    });
    return this.#one(id);
  }

  async remove(id: string) {
    // A delivery to oneself stays one's own to stop, even once the dashboard is out of sight (it is paused then).
    const slug = (await this.#ownPersonal(id)) ?? (await this.#changeable(id)).r.slug;
    await this.#s.db.query('DELETE FROM dashboard_schedules WHERE id = $1', [id]);
    return { id, dashboard: slug };
  }

  /** The dashboard of a delivery the person asking sends to themselves in this team; null for any other. */
  async #ownPersonal(id: string): Promise<string | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [r] = await this.#s.db.query<{ slug: string }>(
      'SELECT d.slug FROM dashboard_schedules s JOIN dashboards d ON d.id = s.dashboard_id WHERE s.id = $1 AND s.personal AND s.created_by = $2 AND d.team_id = $3',
      [id, this.#who.userId, this.#who.teamId],
    );
    return r?.slug ?? null;
  }

  /** Sends a delivery now to the person asking only, read with their own permissions: to see how it looks. */
  async test(id: string) {
    const { r } = await this.#find(id);
    if (!this.#mailer) throw new UserError('Email is not set up in this installation (SMTP_URL), so nothing can be sent.', 'invalid', 'schedule.no_mail');
    if (!(await TEST_BRAKE.take(this.#s.db, this.#who.userId))) {
      throw new UserError('You sent several tests in a row. Wait a few minutes before the next one.', 'invalid', 'schedule.test_limit');
    }
    const read = await readPublished(this.#s, this.#who, r.slug, r.filters, { fresh: true, also: r.condition ? conditionSources(r.condition) : [] });
    // An alert's test says how its condition stands now, whatever it is.
    let alert: AlertMail | undefined;
    if (r.condition) {
      const check = await withEvents(this.#s, r.team_id, checkCondition(r.condition, read.result.data, read.money));
      alert = { event: check.holds === null ? 'unknown' : check.holds ? 'firing' : 'quiet', condition: r.condition, check, sources: sourceNames(read.page.doc) };
    }
    const { messages, pdfFailed } = await compose(
      this.#s,
      this.#who,
      read,
      {
        slug: r.slug,
        filters: r.filters,
        attachCsv: r.attach_csv,
        dataFormat: r.data_format,
        attachPdf: r.attach_pdf,
        when: whenOf(r),
        scheduledBy: r.created_by_name,
        test: true,
        ...(alert ? { alert } : {}),
        summary: r.summary ? {} : null,
        // A test goes to the person asking only, never to a channel.
        channels: false,
      },
      // As a member gets it, without a link to stop it: the person asking is not on its list.
      [{ email: this.#who.email, stop: null, outside: false }],
      this.#pdf,
    );
    try {
      await this.#mailer.send(messages[0]!);
    } catch (err) {
      log.error('schedules', 'The mail server did not take a test delivery', err);
      throw new UserError('The mail server did not accept the message. Check the email settings of the installation.', 'invalid', 'schedule.send_failed');
    }
    // Sent all the same without the PDF; the person is told it is missing.
    return { sent: true, to: this.#who.email, ...(pdfFailed ? { pdf_failed: true } : {}), ...(alert ? { holds: alert.check.holds } : {}) };
  }

  /**
   * While an alert is being set: the columns of the sources it may read, and
   * its condition checked against the data as it is now (from the cache), as
   * the person setting it sees it. Nothing is saved.
   */
  async check(name: string, input: { filters?: unknown; condition?: unknown; sources?: unknown }) {
    const d = await this.#dashboards().forSchedules(name);
    if (!d.can_schedule && !d.can_manage_all) {
      throw new UserError(`Only people who edit "${name}" schedule its delivery.`, 'forbidden', 'schedule.forbidden', { p1: name });
    }
    if (!d.published) throw new UserError(`Publish "${name}" first: a delivery sends the published version.`, 'invalid', 'schedule.unpublished', { p1: name });
    const doc = (await this.#dashboards().get(name, 'published')).doc;
    const filters = parseFilters(doc, input.filters);
    const condition = parseCondition(doc, input.condition);
    const asked = Array.isArray(input.sources) ? input.sources.filter((x): x is string => typeof x === 'string' && Object.hasOwn(doc.data ?? {}, x)) : [];
    const sources = [...new Set([...asked, ...(condition ? conditionSources(condition) : [])])].slice(0, 4);
    if (!sources.length) return { columns: {}, check: null };
    const read = await readPublished(this.#s, this.#who, name, filters, { fresh: false, only: sources });
    return {
      // Null for a source that could not be read.
      columns: Object.fromEntries(
        sources.map((s) => {
          const data = read.result.data[s];
          return [s, data && !('error' in data) ? data.columns.map((c) => c.name) : null];
        }),
      ),
      check: condition ? checkCondition(condition, read.result.data, read.money) : null,
    };
  }
}

/** Marks how the last run went; some failures also pause the delivery until someone looks at it. */
/** Records a run; one that stops the delivery, or a third failure in a row, is told to its author (scheduled.ts). */
async function record(services: McpServices, mailer: Mailer, id: string, status: 'sent' | 'failed' | 'checked', error: ScheduleError | null, pause = false) {
  const notice = await recordRun(services.db, 'delivery', id, { status, error, pause });
  if (notice) await sendNotice(services, mailer, { kind: 'delivery', notice, id, error });
}

/** Checks of an alert the strip beside it shows; the table keeps a few more. */
const CHECKS_SHOWN = 30;
const CHECKS_KEPT = 60;

/** One check of an alert, for its strip: whether it held (null: it could not be checked). The latest 60 are kept. */
async function recordCheck(services: McpServices, id: string, holds: boolean | null) {
  await services.db.query('INSERT INTO schedule_checks (schedule_id, holds) VALUES ($1, $2)', [id, holds]);
  await services.db.query(
    `DELETE FROM schedule_checks WHERE schedule_id = $1 AND checked_at < (
       SELECT checked_at FROM schedule_checks WHERE schedule_id = $1 ORDER BY checked_at DESC OFFSET $2 LIMIT 1)`,
    [id, CHECKS_KEPT - 1],
  );
}

/**
 * What the team's calendar says about the days a check found something on: a launch, a holiday or an incident
 * explains a move better than a guess, and is said next to it.
 */
async function withEvents(services: McpServices, teamId: string, check: Check): Promise<Check> {
  const days = [...new Set((check.findings ?? []).flatMap((f) => (f.fired && f.at && /^\d{4}-\d{2}-\d{2}/.test(f.at) ? [f.at.slice(0, 10)] : [])))].sort();
  if (!days.length) return check;
  const events = await listEvents(services.db, teamId, { from: days[0], to: days.at(-1) }).catch(() => []);
  if (!events.length) return check;
  return {
    ...check,
    findings: check.findings!.map((f) => {
      if (!f.fired || !f.at) return f;
      const day = f.at.slice(0, 10);
      const on = events.filter((e) => e.day <= day && (e.end_day ?? e.day) >= day).map((e) => e.label);
      return on.length ? { ...f, events: on } : f;
    }),
  };
}

/** Keeps what an alert's check found: its state, since when, the figures it read, and when it last went out. */
async function settle(services: McpServices, id: string, check: Check, sent: boolean) {
  const state = check.holds ? 'firing' : 'ok';
  await services.db.query(
    `UPDATE dashboard_schedules SET alert_state = $2, alert_since = CASE WHEN alert_state IS DISTINCT FROM $2 THEN now() ELSE alert_since END,
            alert_check = $3, alert_sent_at = CASE WHEN $4 THEN now() ELSE alert_sent_at END
      WHERE id = $1`,
    [id, state, JSON.stringify(check), sent],
  );
}

/** How one delivery's run went; 'again' when nothing reached anyone and a later attempt may. */
type Delivered = 'sent' | 'failed' | 'checked' | 'again';

/** Attempts of a delivery that reached nobody (the mail server refused, its data could not be read). */
const DELIVERY_ATTEMPTS = 3;
/** The wait before the next attempt, times the attempts so far: 10 minutes, then 20. */
const DELIVERY_RETRY_MS = 10 * 60_000;

/**
 * One delivery's run: its data read as the person who set it, an alert checked, the emails sent and the notice
 * posted. Nothing is recorded when it reaches nobody and `lastTry` is false: it is tried again.
 */
async function deliverOne(
  services: McpServices,
  mailer: Mailer,
  pdf: PageRenderer | undefined,
  ai: { model?: ((apiKey: string) => ModelCall) | undefined },
  r: ScheduleRow,
  lastTry: boolean,
): Promise<Delivered> {
  const fail = async (error: ScheduleError, pause = false): Promise<Delivered> => {
    await record(services, mailer, r.id, 'failed', error, pause);
    return 'failed';
  };
  // Whether an email or a notice went out: from then on it is never tried again.
  let reached = false;
  try {
    const who = await principalFor(services.db, r.created_by, r.team_id);
    if (!who) return fail('owner_left', true);
    const dashboards = new Dashboards(services, who);
    const d = await dashboards.forSchedules(r.slug).catch(() => null);
    if (!d || (r.personal ? !d.can_read : !d.can_schedule)) return fail('no_access', true);
    if (!d.published) return fail('unpublished', true);
    // Members who no longer see it are left out, and addresses outside the team in a domain
    // the organization no longer approves; the others still get it.
    const chosen = new Map(
      (await services.db.query<{ user_id: string; token: string }>('SELECT user_id, token FROM dashboard_schedule_recipients WHERE schedule_id = $1', [r.id])).map((x) => [
        x.user_id,
        x.token,
      ]),
    );
    const domains = await deliveryDomains(services.db, r.team_id);
    const audience = await dashboards.audience(r.slug);
    const members: Addressee[] = audience.filter((m) => chosen.has(m.user_id)).map((m) => ({ email: m.email, stop: chosen.get(m.user_id)!, outside: false }));
    const guests = await services.db.query<{ email: string; token: string }>('SELECT email, token FROM dashboard_schedule_guests WHERE schedule_id = $1 ORDER BY email', [r.id]);
    // An address added from outside whose owner joined the team since: the dashboard's access
    // decides for them now, and nobody gets the same email twice.
    const joined = new Set(
      guests.length
        ? (
            await services.db.query<{ email: string }>(
              'SELECT lower(u.email) AS email FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND lower(u.email) = ANY($2::text[])',
              [r.team_id, guests.map((g) => g.email)],
            )
          ).map((m) => m.email)
        : [],
    );
    const sees = new Set(audience.map((m) => m.email.toLowerCase()));
    const already = new Set(members.map((m) => m.email.toLowerCase()));
    const to: Addressee[] = [
      ...members,
      ...guests
        .filter((g) => domains.includes(domainOf(g.email)) && (!joined.has(g.email) || sees.has(g.email)) && !already.has(g.email))
        .map((g) => ({ email: g.email, stop: g.token, outside: true })),
    ];
    const linked = (await services.db.query<{ channel_id: string }>('SELECT channel_id FROM dashboard_schedule_channels WHERE schedule_id = $1', [r.id])).map((c) => c.channel_id);
    // Checked at every run, as outside addresses are: an organization that turns channels off stops what was set up before.
    const channelsOff = linked.length > 0 && !(await channelsAllowed(services.db, r.team_id));
    const channels = channelsOff ? [] : linked;
    if (!to.length && !channels.length) return fail(channelsOff ? 'channels_off' : 'no_recipients');
    // Nobody waits for it: its queries leave people a turn on each connection.
    const read = await readPublished(services, who, r.slug, r.filters, { fresh: true, also: r.condition ? conditionSources(r.condition) : [], lane: 'background' });
    let alert: AlertMail | undefined;
    if (r.condition) {
      const check = await withEvents(services, r.team_id, checkCondition(r.condition, read.result.data, read.money));
      await recordCheck(services, r.id, check.holds);
      if (check.holds === null) {
        // Nothing is known: the state stays as it was, and the next check tries again.
        await services.db.query('UPDATE dashboard_schedules SET alert_check = $2 WHERE id = $1', [r.id, JSON.stringify(check)]);
        return fail('figure_failed');
      }
      const event = alertEvent(r.condition, r.alert_state, check.holds);
      if (!event) {
        await settle(services, r.id, check, false);
        await record(services, mailer, r.id, 'checked', null);
        return 'checked';
      }
      alert = { event, condition: r.condition, check, sources: sourceNames(read.page.doc) };
    }
    const { messages, failedSources, pdfFailed, notice } = await compose(
      services,
      who,
      read,
      {
        slug: r.slug,
        filters: r.filters,
        attachCsv: r.attach_csv,
        dataFormat: r.data_format,
        attachPdf: r.attach_pdf,
        when: whenOf(r),
        scheduledBy: r.created_by_name,
        test: false,
        ...(alert ? { alert } : {}),
        summary: r.summary ? { model: ai.model } : null,
        channels: channels.length > 0,
      },
      to,
      pdf,
    );
    let delivered = 0;
    for (const m of messages) {
      try {
        await mailer.send(m);
        delivered++;
        reached = true;
      } catch (err) {
        log.error('schedules', 'Sending a delivery failed', err);
      }
    }
    // And to the team's channels: the same words, without the files. All at once: each may take half a minute
    // to give up (three tries), and twenty one after another would hold this delivery past its time.
    const posted = (await Promise.all(channels.map((channel) => postToChannel(services, channel, notice)))).filter(Boolean).length;
    if (posted) reached = true;
    if (!delivered && !posted) {
      // An alert keeps its state: the next check sends it again.
      if (alert) await services.db.query('UPDATE dashboard_schedules SET alert_check = $2 WHERE id = $1', [r.id, JSON.stringify(alert.check)]);
      // Nothing reached anyone (the mail server refused): a later attempt may.
      if (!lastTry) return 'again';
      return fail(messages.length ? 'send_failed' : 'channel_failed');
    }
    if (alert) await settle(services, r.id, alert.check, true);
    await record(
      services,
      mailer,
      r.id,
      'sent',
      delivered < messages.length
        ? 'send_failed'
        : posted < channels.length
          ? 'channel_failed'
          : channelsOff
            ? 'channels_off'
            : failedSources
              ? 'data_failed'
              : pdfFailed
                ? 'pdf_failed'
                : null,
    );
    return 'sent';
  } catch (err) {
    log.error('schedules', 'A delivery failed', err);
    // Tried again only when nobody got it yet: never sent twice.
    if (!lastTry && !reached) return 'again';
    return fail('data_failed');
  }
}

/**
 * A delivery's run as a background job (src/jobs.ts). A few run at once, each as its own place, so a large batch
 * at 8:00 does not go out one after another. One that reached nobody is queued again a little later (a new job:
 * one whose process stopped halfway is not, as it may have sent its emails), up to DELIVERY_ATTEMPTS.
 */
function deliveryJob(
  mailer: Mailer,
  pdf: PageRenderer | undefined,
  ai: { model?: ((apiKey: string) => ModelCall) | undefined },
  counts?: { sent: number; failed: number },
): JobHandler<McpServices> {
  return {
    kind: 'delivery',
    concurrency: 3,
    timeoutMs: 15 * 60_000,
    maxAttempts: 1,
    backoffMs: () => 0,
    async run(services, job) {
      const [r] = await services.db.query<ScheduleRow>(`${SELECT} WHERE s.id = $1`, [job.subjectId]);
      // Deleted or paused since it was queued: nothing to do.
      if (!r || r.paused) return { skipped: true };
      const attempt = typeof job.payload['attempt'] === 'number' ? job.payload['attempt'] : 1;
      const outcome = await deliverOne(services, mailer, pdf, ai, r, attempt >= DELIVERY_ATTEMPTS);
      if (outcome === 'again') {
        await enqueue(services.db, { kind: 'delivery', subjectId: r.id, teamId: r.team_id, payload: { attempt: attempt + 1 }, runAfter: new Date(Date.now() + attempt * DELIVERY_RETRY_MS) });
        return { again: attempt + 1 };
      }
      if (counts && outcome !== 'checked') counts[outcome]++;
      return { status: outcome };
    },
  };
}

/** Deliveries claimed in one go: claiming only queues their runs, so it is quick. */
const CLAIM_LIMIT = 50;

/**
 * Queues a run of each delivery whose time came. Each is claimed first (its next time moved forward in one
 * statement), so another process that saw it due too skips it. A delivery missed while the server was off goes
 * out once. An alert is checked, and sent only when what it found calls for an email.
 */
async function claimDueSchedules(services: McpServices, now: Date): Promise<number> {
  const due = await services.db.query<ScheduleRow>(`${SELECT} WHERE NOT s.paused AND s.next_run_at <= $1 ORDER BY s.next_run_at LIMIT ${CLAIM_LIMIT}`, [now]);
  let queued = 0;
  for (const r of due) {
    const region = await teamRegion(services, r.team_id);
    const claimed = await services.db.query(
      'UPDATE dashboard_schedules SET next_run_at = $2 WHERE id = $1 AND next_run_at = $3 AND NOT paused RETURNING id',
      [r.id, nextRun(whenOf(r), region.timeZone, now), r.next_run_at],
    );
    if (!claimed.length) continue;
    await enqueue(services.db, { kind: 'delivery', subjectId: r.id, teamId: r.team_id });
    queued++;
  }
  return queued;
}

/** Queues the deliveries whose time came and runs the queued ones until none is left; how many went out and failed. */
export async function runDueSchedules(
  services: McpServices,
  mailer: Mailer,
  now = new Date(),
  pdf?: PageRenderer,
  /** The model that writes summaries; the organization's by default (tests pass their own). */
  ai: { model?: ((apiKey: string) => ModelCall) | undefined } = {},
): Promise<{ sent: number; failed: number }> {
  await claimDueSchedules(services, now);
  const counts = { sent: 0, failed: 0 };
  await runDueJobs(services.db, services, [deliveryJob(mailer, pdf, ai, counts)]);
  return counts;
}

/** What the link to stop a delivery shows: which delivery, for whom, in the team's language. Null for a link that no longer works. */
export async function stopLink(services: McpServices, token: string) {
  if (!/^[\w-]{20,64}$/.test(token)) return null;
  const rows = await services.db.query<{
    schedule_id: string;
    email: string;
    outside: boolean;
    title: string;
    slug: string;
    team_id: string;
    team: string;
    organization_id: string;
    scheduled_by: string;
    frequency: Frequency;
    weekday: number | null;
    month_day: number | null;
    hour: number;
  }>(
    `SELECT s.id AS schedule_id, p.email, p.outside, d.title, d.slug, t.id AS team_id, t.name AS team, t.organization_id, u.name AS scheduled_by,
            s.frequency, s.weekday, s.month_day, s.hour
       FROM (SELECT r.schedule_id, m.email, false AS outside FROM dashboard_schedule_recipients r JOIN users m ON m.id = r.user_id WHERE r.token = $1
             UNION ALL
             SELECT g.schedule_id, g.email, true AS outside FROM dashboard_schedule_guests g WHERE g.token = $1) p
       JOIN dashboard_schedules s ON s.id = p.schedule_id
       JOIN dashboards d ON d.id = s.dashboard_id
       JOIN teams t ON t.id = d.team_id
       JOIN users u ON u.id = s.created_by`,
    [token],
  );
  const r = rows[0];
  if (!r) {
    // A scheduled investigation's answers come with the same kind of link.
    const found = await investigationStopLink(services, token);
    return found ? { ...found, kind: 'investigation' as const, outside: false, slug: '', region: await teamRegion(services, found.team_id) } : null;
  }
  const region = await teamRegion(services, r.team_id);
  return { ...r, kind: 'delivery' as const, when: whenOf(r as unknown as ScheduleRow), region };
}

/** Stops a delivery for whoever holds the link: they leave its list. Recorded in the team's audit log. */
export async function stopDelivery(services: McpServices, token: string): Promise<boolean> {
  const found = await stopLink(services, token);
  if (!found) return false;
  const gone =
    found.kind === 'investigation'
      ? await services.db.query('DELETE FROM analysis_schedule_recipients WHERE token = $1 RETURNING user_id', [token])
      : found.outside
        ? await services.db.query('DELETE FROM dashboard_schedule_guests WHERE token = $1 RETURNING email', [token])
        : await services.db.query('DELETE FROM dashboard_schedule_recipients WHERE token = $1 RETURNING user_id', [token]);
  if (!gone.length) return false;
  // Remembered, so nobody else adds them back to it.
  if (found.kind === 'delivery') {
    await services.db.query('UPDATE dashboard_schedules SET stopped_by = array_append(stopped_by, $2) WHERE id = $1 AND NOT ($2 = ANY(stopped_by))', [
      found.schedule_id,
      found.email.toLowerCase(),
    ]);
  }
  await audit(services.db, {
    organizationId: found.organization_id,
    teamId: found.team_id,
    action: found.kind === 'investigation' ? 'investigation.unsubscribe' : 'schedule.unsubscribe',
    target: found.kind === 'investigation' ? found.title : found.slug,
    details: { email: found.email, outside: found.outside },
  });
  return true;
}

/** Looks for due deliveries now and every minute. The timer never keeps the process alive. */
export function startSchedules(services: McpServices, mailer: Mailer, pdf?: PageRenderer, everyMs = 60_000): NodeJS.Timeout {
  const handler = deliveryJob(mailer, pdf, {});
  let checking = false;
  let places = 0;
  // Each place takes the next queued delivery as soon as its own ends, until none is left.
  const work = async () => {
    places += 1;
    try {
      while (await runNextJob(services.db, services, handler));
    } catch (err) {
      log.error('schedules', 'Running the due deliveries failed', err);
    } finally {
      places -= 1;
    }
  };
  const once = async () => {
    if (checking) return;
    checking = true;
    try {
      await requeueStale(services.db, () => handler.maxAttempts);
      await claimDueSchedules(services, new Date());
    } catch (err) {
      log.error('schedules', 'Running the due deliveries failed', err);
    } finally {
      checking = false;
    }
    while (places < handler.concurrency) void work();
  };
  void once();
  const timer = setInterval(() => void once(), everyMs);
  timer.unref();
  return timer;
}
