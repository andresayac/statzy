import { auditPerson } from '../../audit.js';
import { log } from '../../log.js';
import { UserError } from '../../errors.js';
import { isReservedQueryName } from '../../shared/template.js';
import { Dashboards, DRILL_PAGE, DRILL_PAGE_MAX, type VersionRef } from '../../dashboards/service.js';
import { trySend, twoFactorAlertMail, type Mailer } from '../../mail.js';
import type { Session, SessionFrom } from '../../sessions.js';
import { clientAddress, Limiter } from '../../limiter.js';
import type { checkApiKey } from '../../ai/agent.js';
import type { checkOpenAiKey } from '../../ai/providers/openai-compatible.js';
import type { McpServices } from '../../mcp.js';
import type { PageRenderer } from '../../render.js';
import { toLanguage } from '../../shared/languages.js';
import type { ChatApiOptions } from './chat.js';
import { memberOf, type Ctx } from '../kit.js';
import { dataFileName, toCsv } from '../../shared/csv.js';
import { filterDependencies, type DashboardDoc } from '../../dashboards/validate.js';

/** A frame's script of the team's own components; none when the team has none. Never cached: approvals change it. */
export function script(c: Ctx, code: string | null): Response {
  if (code === null) return c.json({ error: 'This team has no components of its own.', code: 'components.none', params: {} }, 404);
  return new Response(code, {
    headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  });
}

/** Emails telling someone that whoever typed their password failed their codes: one a day at most. */
const TWO_FACTOR_ALERTS = new Limiter('two-factor-alert', 1, 24 * 3_600_000);

export interface ApiOptions {
  publicUrl: string;
  locale: string;
  mailer?: Mailer | undefined;
  /** Prints dashboards as PDF for scheduled deliveries. */
  pdf?: PageRenderer | undefined;
  /** The assistant's model client and key check; tests replace them. */
  ai?: (ChatApiOptions & { checkKey?: typeof checkApiKey | undefined; checkOpenAiKey?: typeof checkOpenAiKey | undefined }) | undefined;
  /** Reverse proxies in front of the platform (TRUST_PROXY): where a visitor's address is read. */
  trustProxy?: number | undefined;
}

/** The address of the connection, as @hono/node-server hands it over. */
function socketAddress(env: unknown): string | undefined {
  type Bindings = { incoming?: { socket?: { remoteAddress?: string } } };
  const e = env as (Bindings & { server?: Bindings }) | undefined;
  return (e?.incoming ?? e?.server?.incoming)?.socket?.remoteAddress;
}

/**
 * What the web API's route files share: where a request comes from, the
 * session and the active team, two-step sign-in's brakes, and how a dashboard's
 * data is read and downloaded.
 */
export function routeContext(services: McpServices, options: ApiOptions) {
  const db = services.db;
  const secure = options.publicUrl.startsWith('https://');

  const trustProxy = options.trustProxy ?? 0;

  let proxyHinted = false;

  /** Where a request comes from, for the brakes on guessing. Undefined when the server cannot tell. */
  const addressOf = (c: Ctx): string | undefined => {
    const forwarded = c.req.header('x-forwarded-for');
    if (forwarded && !trustProxy && !proxyHinted) {
      proxyHinted = true;
      log.warn(
        'api',
        'A request came with X-Forwarded-For while TRUST_PROXY is 0. If the platform runs behind a reverse proxy, set TRUST_PROXY to the number of proxies: until then every visitor counts as the proxy for the brakes on guessing. Without a proxy, leave it at 0.',
      );
    }
    return clientAddress(socketAddress(c.env), forwarded, trustProxy);
  };

  /** Where a request comes from, kept with a session it opens: the person sees it among their open sessions. */
  const from = (c: Ctx): SessionFrom => ({ address: addressOf(c), userAgent: c.req.header('user-agent') });

  /** A session opened for someone: in the activity log of each organization they belong to, with how and from where. */
  const signedIn = (c: Ctx, userId: string, method: string) => auditPerson(db, userId, { action: 'auth.sign_in', details: { method, address: addressOf(c) ?? null } });

  /**
   * A wrong code of two-step sign-in, in the person's activity logs. When their
   * brakes now refuse codes, whoever typed them knows the password: the person
   * gets an email saying so, once a day at most.
   */
  const codeFailed = async (c: Ctx, userId: string, braked: boolean) => {
    const address = addressOf(c) ?? null;
    await auditPerson(db, userId, { action: 'auth.two_factor_failed', details: { braked, address } });
    if (!braked || !options.mailer || !(await TWO_FACTOR_ALERTS.take(db, userId))) return;
    const [person] = await db.query<{ email: string; language: string | null }>('SELECT email, language FROM users WHERE id = $1', [userId]);
    if (person) {
      await trySend(
        options.mailer,
        twoFactorAlertMail({ to: person.email, at: new Date(), address, url: `${options.publicUrl}/security` }, { locale: options.locale, timeZone: services.timeZone, language: toLanguage(person.language) }),
      );
    }
  };

  /** The same from a session's routes (turning it off, new recovery codes), which throw what checkCode said. */
  const codeRefused = async (c: Ctx, userId: string, err: unknown) => {
    if (err instanceof UserError && (err.code === 'two_factor.wrong_code' || err.code === 'two_factor.too_many')) await codeFailed(c, userId, err.code === 'two_factor.too_many');
  };

  const needSession = (c: Ctx): Session | null => c.get('session') ?? null;

  const codeOf = (b: Record<string, unknown>) => (typeof b['code'] === 'string' ? b['code'] : '');

  /** Everything below needs a session with an active team. */
  const withTeam = (c: Ctx) => {
    const { session, who } = memberOf(c);
    return { session, dashboards: new Dashboards(services, who) };
  };

  /**
   * The list filters whose choices follow another list or search filter, and
   * which ones: changing one of those clears the choices that follow it, in
   * the page (a period that changes keeps them; the server leaves out any
   * that are no longer choices).
   */
  const followedFilters = (doc: DashboardDoc): Record<string, string[]> => {
    const kinds = new Map((doc.filters ?? []).map((f) => [f.name, f.type]));
    const out: Record<string, string[]> = {};
    for (const [name, parents] of filterDependencies(doc)) {
      const followed = parents.filter((p) => kinds.get(p) === 'list' || kinds.get(p) === 'search');
      if (followed.length) out[name] = followed;
    }
    return out;
  };

  /** draft, published, or an earlier version by number. */
  const versionOf = (v: string | undefined): VersionRef | undefined =>
    v === 'draft' || v === 'published' ? v : v && /^\d{1,6}$/.test(v) ? Number(v) : undefined;

  /** Splits a data request's query: filter values, detail-list inputs (in.NAME) and options. */
  const dataQuery = (c: Ctx) => {
    const { version, fresh, tab, ...rest } = c.req.queries();
    const values: Record<string, string[]> = {};
    const inputs: Record<string, string> = {};
    for (const [key, list] of Object.entries(rest)) {
      if (key.startsWith('in.')) inputs[key.slice(3)] = list[0] ?? '';
      // A detail list's paging (page.offset, page.limit): dotted, so no filter's name can be the same.
      else if (key.startsWith('page.')) continue;
      // The request's own options (a download's format, a share key) are never a filter's value.
      else if (!isReservedQueryName(key)) values[key] = list;
    }
    return {
      kind: versionOf(version?.[0]),
      fresh: fresh?.[0] === '1',
      tab: tab?.[0],
      values,
      inputs,
    };
  };

  /**
   * Rows as a file to download: CSV, or the format a plugin adds that the
   * request names (?format=xlsx). The name is made of its parts and the day.
   */
  /**
   * A page of a detail list's rows (?page.offset=, ?page.limit=): the rows are read once,
   * up to DRILL_ROW_LIMIT, and sliced here, so every page and the download
   * share one query. total is what was read; truncated, that the data has more.
   */
  const drillPage = (
    c: Ctx,
    r: { label: string; headers: Record<string, string>; columns: { name: string; type: string }[]; rows: unknown[][]; truncated: boolean },
  ) => {
    const number = (v: string | undefined, min: number, max: number, fallback: number) => {
      const n = Number(v);
      return v !== undefined && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
    };
    const limit = number(c.req.query('page.limit'), 1, DRILL_PAGE_MAX, DRILL_PAGE);
    const offset = number(c.req.query('page.offset'), 0, Math.max(0, r.rows.length - 1), 0);
    return {
      label: r.label,
      columns: r.columns.map(({ name, type }) => ({ name, type, title: r.headers[name] ?? name })),
      rows: r.rows.slice(offset, offset + limit),
      offset,
      total: r.rows.length,
      truncated: r.truncated,
    };
  };

  /** Formats plugins add, as the web app offers them next to CSV. */
  const dataFormats = () => (services.serverPlugins?.formats ?? []).map(({ id, title, extension, texts }) => ({ id, title, extension, texts: texts ?? {} }));

  const dataResponse = async (
    c: Ctx,
    o: { name: string[]; title: string; columns: { name: string; type?: string }[]; rows: unknown[][]; truncated: boolean; locale?: string | undefined },
  ) => {
    const id = c.req.query('format') || 'csv';
    const locale = o.locale ?? options.locale;
    const day = new Date().toISOString().slice(0, 10);
    const common = { 'cache-control': 'no-store', ...(o.truncated ? { 'x-truncated': '1' } : {}) };
    // A file cut at the rows read says so in its name: the data has more.
    const name = o.truncated ? [...o.name, `first-${o.rows.length}-rows`] : o.name;
    if (id === 'csv') {
      return c.body(toCsv(o.columns, o.rows, locale), 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${dataFileName('csv', ...name, day)}"`,
        ...common,
      });
    }
    const format = services.serverPlugins?.format(id);
    if (!format) throw new UserError(`There is no format "${id}". Formats: csv${(services.serverPlugins?.formats ?? []).map((f) => `, ${f.id}`).join('')}.`, 'invalid', 'format.unknown', { p1: id });
    const bytes = await services.serverPlugins!.write(id, { title: o.title, columns: o.columns, rows: o.rows, locale });
    return c.body(new Uint8Array(bytes), 200, {
      'content-type': format.contentType,
      'content-disposition': `attachment; filename="${dataFileName(format.extension, ...name, day)}"`,
      ...common,
    });
  };

  return { services, options, db, secure, addressOf, from, signedIn, codeFailed, codeRefused, needSession, withTeam, codeOf, followedFilters, versionOf, dataQuery, dataFormats, dataResponse, drillPage };
}

export type RouteContext = ReturnType<typeof routeContext>;
