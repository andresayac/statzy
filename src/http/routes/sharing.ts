import { audit } from '../../audit.js';
import { log } from '../../log.js';
import { UserError } from '../../errors.js';
import { Dashboards, type FilterValues } from '../../dashboards/service.js';
import { TeamShares } from '../../dashboards/team-shares.js';
import { addressKey, Limiter } from '../../limiter.js';
import { body, fail, str, type ApiApp, type Ctx } from '../kit.js';
import { numberNodes } from '../../dashboards/nodes.js';
import { pageView } from '../pages.js';
import type { DashboardDoc } from '../../dashboards/validate.js';
import { countShareUse, createShareLink, embedFilters, isUnlocked, listShareLinks, openShareLink, revokeShareLink, shareLinksEnabled, unlockShareLink, type OpenedLink } from '../../shares.js';
import { script, type RouteContext } from './context.js';

/**
 * Requests of a share link that query the team's databases, per link and
 * visitor's address, in ten minutes: far more than people reading it (a view
 * asks once, and again for each filter they change), far fewer than a script
 * trying filter after filter.
 */
export const SHARE_QUERIES = new Limiter('share-queries', 600, 10 * 60_000);

const QUERYING_SHARE_PATH = /^\/api\/shared\/[^/]+\/(data|csv\/[^/]+|drill\/[^/]+(\/csv)?)$/;

/** Sharing: links, the page a link opens, and dashboards shared with other teams. */
export function sharingRoutes(app: ApiApp, k: RouteContext) {
  const { services, options, db, addressOf, withTeam, followedFilters, dataQuery, dataFormats, dataResponse, drillPage } = k;

  /** Links of a dashboard, for those who can edit it; whether its organization allows them. */
  app.get('/api/dashboards/:name/links', async (c) => {
    const ctx = withTeam(c);
    const d = await ctx.dashboards.forLinks(c.req.param('name'));
    const who = ctx.session.principal!;
    return c.json({
      enabled: await shareLinksEnabled(db, who.organizationId),
      links: await listShareLinks(db, d.id),
      url_base: `${options.publicUrl}/s/`,
      embed_base: `${options.publicUrl}/embed/`,
    });
  });

  /** A new link; its full address is only in this answer. */
  app.post('/api/dashboards/:name/links', async (c) => {
    const ctx = withTeam(c);
    const d = await ctx.dashboards.forSharing(c.req.param('name'));
    const who = ctx.session.principal!;
    const b = await body(c);
    // Only a number counts: null, "" or false would read as 0, "until revoked".
    const days = typeof b['expires_days'] === 'number' ? b['expires_days'] : Number.NaN;
    // Embedded in other sites: which ones, and whether each view needs a token their server signs.
    const e = b['embed'];
    const embed =
      e && typeof e === 'object' && !Array.isArray(e)
        ? (() => {
            const { sites, signed } = e as { sites?: unknown; signed?: unknown };
            return { sites: Array.isArray(sites) && sites.every((x) => typeof x === 'string') ? (sites as string[]) : [], signed: signed === true };
          })()
        : undefined;
    const link = await createShareLink(
      db,
      who,
      d.id,
      {
        expiresDays: Number.isInteger(days) ? days : -1,
        password: str(b, 'password'),
        label: str(b, 'label'),
        embed,
      },
      services.pool.box,
    );
    await audit(db, {
      organizationId: who.organizationId,
      teamId: who.teamId,
      actorId: who.userId,
      action: 'share.create',
      target: d.name,
      details: {
        link: link.prefix,
        expires_days: days,
        password: Boolean(str(b, 'password')?.trim()),
        label: str(b, 'label') ?? '',
        // The sites that may show it, named: the team's data goes to their pages.
        ...(link.embed_sites.length ? { embed_sites: link.embed_sites, signed: Boolean(link.secret) } : {}),
      },
    });
    return c.json({ ...link, url: `${options.publicUrl}/s/${link.token}`, ...(link.embed_sites.length ? { embed_url: `${options.publicUrl}/embed/${link.token}` } : {}) });
  });

  app.delete('/api/dashboards/:name/links/:prefix', async (c) => {
    const ctx = withTeam(c);
    const d = await ctx.dashboards.forLinks(c.req.param('name'));
    const who = ctx.session.principal!;
    await revokeShareLink(db, d.id, c.req.param('prefix'));
    await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'share.revoke', target: d.name, details: { link: c.req.param('prefix') } });
    return c.json({ ok: true });
  });

  /**
   * What someone who opens a link reaches: the published version and its data,
   * nothing else. Queries run as the person who created the link.
   */
  /**
   * Errors for someone outside the team: what the platform says about the link
   * itself, and nothing about the team's servers (addresses, databases, queries).
   */
  const UNAVAILABLE = 'These figures cannot be loaded right now. Try again later.';

  const sharedFail = (c: Ctx, err: unknown) => {
    if (err instanceof UserError && err.code && /^(share|team_share|dashboard)\./.test(err.code)) return fail(c, err);
    if (!(err instanceof UserError)) log.error('shared', 'A shared dashboard could not be answered', err);
    return c.json({ error: UNAVAILABLE, code: 'share.unavailable' }, 503);
  };

  const shared = async (c: Ctx): Promise<{ opened: OpenedLink; dashboards: Dashboards; fixed?: FilterValues } | Response> => {
    const opened = await openShareLink(db, c.req.param('token') ?? '');
    const key = c.req.header('x-share-key') ?? c.req.query('key');
    let fixed: FilterValues | undefined;
    if (opened.link.embed_secret) {
      // A signed link opens only with a token the site's server signed for this view: its address alone shows nothing.
      const f = await embedFilters(services.pool.box, opened.link, key);
      if (!f) {
        return c.json(
          { error: 'This view opens only inside the site that shows it, with a token that has not expired. Reload that page.', code: 'share.token_needed', needs_token: true },
          401,
        );
      }
      fixed = f;
    } else if (!(await isUnlocked(db, opened.link, key))) {
      return c.json({ error: 'This link has a password.', code: 'share.password_needed', needs_password: true }, 401);
    }
    // What runs queries on the team's databases (data, downloads, detail lists) is braked per link and visitor:
    // anyone holding the link could otherwise send query after query, each with other filters past the cache.
    if (QUERYING_SHARE_PATH.test(c.req.path)) {
      const from = addressOf(c);
      const wait = await SHARE_QUERIES.wait(db, `${opened.link.id}\n${(from && addressKey(from)) ?? 'unknown'}`);
      if (wait !== null) {
        return c.json({ error: 'Too many requests for these figures from here. Wait a few minutes and try again.', code: 'share.too_many' }, 429, { 'retry-after': String(wait) });
      }
    }
    c.header('cache-control', 'no-store');
    c.header('referrer-policy', 'no-referrer');
    return { opened, dashboards: new Dashboards(services, opened.who), ...(fixed ? { fixed } : {}) };
  };

  /**
   * A dashboard shared read-only: by link (anyone holding it) or with another
   * team (its members, signed in). What it reaches is the same: the published
   * version, its data, its downloads and detail lists, read as whoever shared it.
   */
  interface SharedPage {
    slug: string;
    dashboards: Dashboards;
    /** The team it comes from. */
    team: string;
    /** Counts a visit (links only). */
    opened?: () => Promise<void>;
    /** Filters a signed view's token fixes. */
    fixed?: FilterValues;
    /** A share link's start: the sites it may be embedded in may show its page's files too. */
    link?: string;
  }

  /**
   * What a signed view fixes: each filter its token names (a date range may
   * come with its dates, name.from and name.to), which must be the
   * dashboard's, and the data sources that list the choices of a fixed list
   * filter, which the view does not give out (they would list everyone's).
   */
  const fixedIn = (doc: DashboardDoc, fixed: FilterValues | undefined) => {
    if (!fixed) return null;
    const names = new Set<string>();
    for (const key of Object.keys(fixed)) {
      const [name, part, ...rest] = key.split('.');
      const f = (doc.filters ?? []).find((x) => x.name === name);
      if (!f || rest.length || (part !== undefined && ((f.type !== 'date_range' && f.type !== 'number_range') || (part !== 'from' && part !== 'to')))) {
        throw new UserError(`The view's token fixes "${key}", which is not a filter of this dashboard.`, 'invalid', 'share.token_filter', { p1: key });
      }
      names.add(name!);
    }
    const hidden = new Set((doc.filters ?? []).flatMap((f) => (f.type === 'list' && names.has(f.name) ? [f.options.data] : [])));
    return { names: [...names], hidden };
  };

  /** The viewer's filters with the fixed ones over them: what the viewer sent for a fixed filter (and its dates) does not count. */
  const withFixed = (values: Record<string, string[]>, fixed: FilterValues | undefined): FilterValues => {
    if (!fixed) return values;
    const out: FilterValues = { ...values };
    for (const key of Object.keys(fixed)) {
      const name = key.split('.')[0]!;
      for (const k of [name, `${name}.from`, `${name}.to`]) delete out[k];
    }
    return { ...out, ...fixed };
  };

  /** The fixed filters of a shared page, read from its published version; null when nothing is fixed. */
  const fixedOf = async (s: SharedPage) => (s.fixed ? fixedIn((await s.dashboards.get(s.slug, 'published')).doc, s.fixed) : null);

  const sharedRoutes = (prefix: string, resolve: (c: Ctx) => Promise<SharedPage | Response>) => {
    app.get(prefix, async (c) => {
      const s = await resolve(c);
      if (s instanceof Response) return s;
      try {
        const d = await s.dashboards.get(s.slug, 'published');
        const fixed = fixedIn(d.doc, s.fixed);
        const region = await s.dashboards.regionOf(d.doc);
        await s.opened?.();
        const doc = d.doc;
        return c.json({
          title: doc.title,
          description: doc.description ?? '',
          version: { number: d.version.number, saved_at: d.version.saved_at },
          team: s.team,
          // Only what drawing and filtering need: not which datasets or parameters are behind it.
          doc: {
            title: doc.title,
            ...(doc.description ? { description: doc.description } : {}),
            ...(doc.filters ? { filters: doc.filters } : {}),
            ...(doc.tabs ? { tabs: doc.tabs } : {}),
            ...(doc.look ? { look: doc.look } : {}),
            data: Object.fromEntries(Object.entries(doc.data ?? {}).map(([k, v]) => [k, { label: v.label ?? k }])),
            drill: Object.fromEntries(Object.entries(doc.drill ?? {}).map(([k, v]) => [k, { label: v.label ?? k, inputs: v.inputs }])),
            html: doc.html,
          },
          frame_html: numberNodes(doc.html),
          frame_plugins: await s.dashboards.pluginScripts(),
          filter_deps: followedFilters(doc),
          locale: region.locale,
          currency: region.currency,
          // Drawn as its own team draws it.
          design: await s.dashboards.designOf(doc),
          // Its team's own components, approved versions only: fetched from this share's own address.
          frame_components: await s.dashboards.ownComponents('published', `${c.req.path}/components.js`),
          // Filters the view's token fixes: the page does not offer them.
          ...(fixed ? { fixed: fixed.names } : {}),
          // The images its page shows, as data: addresses.
          assets: await s.dashboards.assetsOf(s.slug, doc.html),
          // A page made outside the platform: where its files are, for this view only.
          page: await pageView(db, services.pool.box, doc, { link: s.link }),
          data_formats: dataFormats(),
        });
      } catch (err) {
        return sharedFail(c, err);
      }
    });

    app.get(`${prefix}/components.js`, async (c) => {
      const s = await resolve(c);
      if (s instanceof Response) return s;
      try {
        return script(c, await s.dashboards.ownComponentsCode('published'));
      } catch (err) {
        return sharedFail(c, err);
      }
    });

    app.get(`${prefix}/data`, async (c) => {
      const s = await resolve(c);
      if (s instanceof Response) return s;
      const q = dataQuery(c);
      try {
        const fixed = await fixedOf(s);
        const result = await s.dashboards.data(s.slug, 'published', withFixed(q.values, s.fixed), c.req.raw.signal, { tab: q.tab, ...(fixed ? { fixed: fixed.names } : {}) });
        for (const [source, value] of Object.entries(result.data)) if ('error' in value) result.data[source] = { error: UNAVAILABLE };
        for (const source of fixed?.hidden ?? []) if (Object.hasOwn(result.data, source)) result.data[source] = { columns: [], rows: [], truncated: false };
        return c.json(result);
      } catch (err) {
        return sharedFail(c, err);
      }
    });

    app.get(`${prefix}/csv/:source`, async (c) => {
      const s = await resolve(c);
      if (s instanceof Response) return s;
      const q = dataQuery(c);
      try {
        const fixed = await fixedOf(s);
        const source = c.req.param('source');
        if (fixed?.hidden.has(source)) throw new UserError(`This dashboard has no data source "${source}".`, 'not_found', 'dashboard.no_source', { p1: source });
        const r = await s.dashboards.sourceRows(s.slug, 'published', withFixed(q.values, s.fixed), source, c.req.raw.signal, fixed?.names);
        const { locale } = await s.dashboards.regionOf({});
        return await dataResponse(c, { name: [s.slug, r.label], title: r.label, columns: r.columns, rows: r.rows, truncated: r.truncated, locale });
      } catch (err) {
        return sharedFail(c, err);
      }
    });

    app.get(`${prefix}/drill/:drill`, async (c) => {
      const s = await resolve(c);
      if (s instanceof Response) return s;
      const q = dataQuery(c);
      try {
        const fixed = await fixedOf(s);
        const r = await s.dashboards.drill(s.slug, 'published', withFixed(q.values, s.fixed), c.req.param('drill'), q.inputs, c.req.raw.signal, {
          ...(fixed ? { fixed: fixed.names } : {}),
        });
        return c.json(drillPage(c, r));
      } catch (err) {
        return sharedFail(c, err);
      }
    });

    app.get(`${prefix}/drill/:drill/csv`, async (c) => {
      const s = await resolve(c);
      if (s instanceof Response) return s;
      const q = dataQuery(c);
      try {
        const fixed = await fixedOf(s);
        const r = await s.dashboards.drill(s.slug, 'published', withFixed(q.values, s.fixed), c.req.param('drill'), q.inputs, c.req.raw.signal, {
          ...(fixed ? { fixed: fixed.names } : {}),
        });
        const columns = r.columns.map((col) => ({ name: r.headers[col.name] ?? col.name, type: col.type }));
        const { locale } = await s.dashboards.regionOf({});
        return await dataResponse(c, { name: [s.slug, r.label], title: r.label, columns, rows: r.rows, truncated: r.truncated, locale });
      } catch (err) {
        return sharedFail(c, err);
      }
    });
  };

  sharedRoutes('/api/shared/:token', async (c) => {
    const s = await shared(c);
    if (s instanceof Response) return s;
    return {
      slug: s.opened.slug,
      dashboards: s.dashboards,
      team: s.opened.who.teamName,
      opened: () => countShareUse(db, s.opened.link.id),
      link: s.opened.link.prefix,
      ...(s.fixed ? { fixed: s.fixed } : {}),
    };
  });

  app.post('/api/shared/:token/unlock', async (c) => {
    try {
      const opened = await openShareLink(db, c.req.param('token') ?? '');
      const key = await unlockShareLink(db, opened.link, str(await body(c), 'password') ?? '', addressOf(c));
      return c.json({ key });
    } catch (err) {
      return sharedFail(c, err);
    }
  });

  // ---- other teams: a dashboard shared with its data, or as a template ----

  /** What other teams share with the team the person is working in. */
  app.get('/api/team-shares', async (c) => {
    const ctx = withTeam(c);
    return c.json({ shares: await new TeamShares(services, ctx.session.principal!).received() });
  });

  // A dashboard another team shared with its data, for the members of the team it was shared with.
  sharedRoutes('/api/team-shares/:id', async (c) => {
    const ctx = withTeam(c);
    const opened = await new TeamShares(services, ctx.session.principal!).open(c.req.param('id') ?? '');
    c.header('cache-control', 'no-store');
    return opened;
  });

  app.get('/api/dashboards/:name/teams', async (c) => {
    const ctx = withTeam(c);
    return c.json(await new TeamShares(services, ctx.session.principal!).forDashboard(c.req.param('name')));
  });

  app.post('/api/dashboards/:name/teams', async (c) => {
    const ctx = withTeam(c);
    const b = await body(c);
    return c.json(await new TeamShares(services, ctx.session.principal!).share(c.req.param('name'), { team: b['team'], mode: b['mode'] }));
  });

  app.delete('/api/dashboards/:name/teams/:org/:team', async (c) => {
    const ctx = withTeam(c);
    return c.json(await new TeamShares(services, ctx.session.principal!).unshare(c.req.param('name'), `${c.req.param('org')}/${c.req.param('team')}`));
  });
}
