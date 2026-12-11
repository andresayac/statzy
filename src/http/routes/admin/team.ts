import { addAreaMember, createArea, deleteArea, findTeam, removeAreaMember, removeMember, renameArea, ROLES, setMember, setPluginEnabled, teamAdminView, type Role } from '../../../admin.js';
import { canManageOrganization, createInvitation, listInvitations, renewInvitation, revokeInvitation } from '../../../access.js';
import { channelsAllowed, createChannel, listChannels, postToChannel, removeChannel, updateChannel } from '../../../channels.js';
import { channelTestNotice } from '../../../schedules/mail.js';
import { removeScheduled, retimeTeamSchedules, setScheduledPaused, teamScheduled } from '../../../scheduled.js';
import { teamRegion } from '../../../workspace.js';
import { teamUsage } from '../../../ai/settings.js';
import { UserError } from '../../../errors.js';
import { decideSuggestion, listSuggestions } from '../../../assistant-memory.js';
import { allowRemovedFiles, deleteGuide, deleteGuideFile, GUIDE_ADMIN_MATCHES, importGuide, guideZip, listGuideFiles, listGuidesForAdmin, readGuide, removedGuideFiles, readGuideFile, saveGuide, searchGuides, searchWords } from '../../../guides.js';
import { datasetRuns, deleteDataset, renameDataset, setCertified, setDatasetCache, teamDataset, teamDatasets } from '../../../catalog.js';
import { setTeamDesignSystem, teamDesignChoices } from '../../../design-systems.js';
import { TeamComponents } from '../../../team-components.js';
import { approveBundle, pageAddress, pageToken, pendingPageCount, pendingPages } from '../../../pages.js';
import { audit, auditBatches, auditExceeds, auditFilters, listAudit, type AuditFilters } from '../../../audit.js';
import { csvFileName, toCsv } from '../../../shared/csv.js';
import { body, str, type ApiApp, type Ctx } from '../../kit.js';
import { canonicalLocale, DEFAULT_CURRENCY, isCurrency, isTimeZone } from '../../../shared/template.js';
import { toolsWaiting } from '../../../apps/apps.js';
import { NOT_FOUND, type AdminContext } from './context.js';
import { readership } from '../../../readership.js';
import { Dashboards } from '../../../dashboards/service.js';

/** Administration of a team: its view, region, design, activity log, invitations, members, areas, datasets and plugins. */
export function teamAdminRoutes(app: ApiApp, k: AdminContext) {
  const { services, options, db, pool, guarded, managedTeam, managedOrganization, teamRef, inviting, deliver, audited } = k;

  const roleOf = (value: unknown): Role => {
    if (typeof value !== 'string' || !ROLES.includes(value as Role)) throw new UserError(`The role must be one of: ${ROLES.join(', ')}.`, 'invalid', 'role.invalid', { p1: ROLES.join(', ') });
    return value as Role;
  };

  app.get(
    '/api/admin/teams/:org/:team',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      // Read at once: none of these depends on another.
      const [org, canManage, view, ai, guides, datasets, invitations, [region], design, ownComponents, appsWaiting, pagesWaiting] = await Promise.all([
        db.query<{ name: string }>('SELECT name FROM organizations WHERE id = $1', [team.organizationId]),
        canManageOrganization(db, s.userId, team.organizationId),
        teamAdminView(db, services.plugins, team.id),
        teamUsage(db, { teamId: team.id, timeZone: services.timeZone }),
        listGuidesForAdmin(db, team.id),
        teamDatasets(db, team.id),
        listInvitations(db, { teamId: team.id }),
        db.query<{ currency: string | null; time_zone: string | null; locale: string | null }>('SELECT currency, time_zone, locale FROM teams WHERE id = $1', [team.id]),
        teamDesignChoices(db, team.id),
        new TeamComponents(db, team.id).list(),
        toolsWaiting(db, team.id),
        pendingPageCount(db, team.id),
      ]);
      return c.json({
        id: teamRef(team),
        name: team.name,
        organization: { id: team.organizationSlug, name: org[0]?.name ?? team.organizationSlug },
        can_manage_organization: canManage,
        ...view,
        ai,
        guides,
        datasets,
        invitations,
        mail: Boolean(options.mailer),
        region: region ?? { currency: null, time_zone: null, locale: null },
        region_defaults: { currency: services.currency ?? DEFAULT_CURRENCY, time_zone: services.timeZone, locale: options.locale },
        // The organization's design systems, and the one the team's dashboards use unless they pick another.
        design,
        // The team's own components and their review.
        own_components: ownComponents,
        // Tools of the team's applications waiting for a lead: new or changed.
        apps_waiting: appsWaiting,
        // Pages made outside the platform waiting for a lead to allow them.
        pages_waiting: pagesWaiting,
      });
    }),
  );

  // Pages made outside the platform waiting for a lead: their files to look at, and allowing them.
  app.get(
    '/api/admin/teams/:org/:team/pages',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const pages = await pendingPages(db, team.id);
      // Each with an address to open it and its files (closed: no other site, no data).
      return c.json({ pages: pages.map((p) => ({ ...p, folder: pageAddress(pageToken(pool.box, { bundle: p.bundle }), '') })) });
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/pages/:bundle/allow',
    // The log names the dashboard whose page was allowed, and what it may reach.
    audited('page.allow', (r) => ({ target: typeof r['dashboard'] === 'string' ? r['dashboard'] : '', details: { sites: Array.isArray(r['sites']) ? r['sites'] : [], files: r['files'] } })),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const bundle = c.req.param('bundle') ?? '';
      const waiting = (await pendingPages(db, team.id)).find((p) => p.bundle === bundle);
      // Whoever manages the team allows it as its lead.
      const info = await approveBundle(db, { teamId: team.id, userId: s.userId, role: 'lead' }, bundle);
      return c.json({ allowed: true, sites: info.sites, dashboard: waiting?.dashboard ?? null, files: info.files });
    }),
  );

  // The team's own components: the assistant proposes them; a lead reviews each version.
  app.get(
    '/api/admin/teams/:org/:team/components',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json({ components: await new TeamComponents(db, team.id).list() });
    }),
  );

  app.get(
    '/api/admin/teams/:org/:team/components/:tag',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await new TeamComponents(db, team.id).detail(c.req.param('tag') ?? ''));
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/components/:tag/:version/review',
    audited('component.review'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const decision = b['decision'] === 'approve' ? 'approve' : b['decision'] === 'reject' ? 'reject' : null;
      if (!decision) throw new UserError('Say whether you approve or reject it.', 'invalid', 'component.decision');
      // Whoever manages the team reviews as its lead.
      return c.json(
        await new TeamComponents(db, team.id).review({ userId: s.userId, role: 'lead' }, c.req.param('tag') ?? '', Number(c.req.param('version')), decision, str(b, 'note')),
      );
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/components/:tag',
    audited('component.delete'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await new TeamComponents(db, team.id).remove({ role: 'lead' }, c.req.param('tag') ?? '');
      return c.json({ ok: true });
    }),
  );

  // The design system the team's dashboards are drawn with, unless one picks another; null: the platform's look.
  app.put(
    '/api/admin/teams/:org/:team/design-system',
    audited('team.design_system'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const value = (await body(c))['design'];
      if (value !== null && typeof value !== 'string') throw new UserError('Send the id of a design system, or null for none.', 'invalid', 'design.invalid');
      return c.json({ design: await setTeamDesignSystem(db, team, value) });
    }),
  );

  // Where the team works: the currency of its money, its "today" and how its numbers and dates read.
  // Each field left empty takes the installation's.
  app.put(
    '/api/admin/teams/:org/:team/region',
    audited('team.region'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const text = (key: string) => (typeof b[key] === 'string' && (b[key] as string).trim() ? (b[key] as string).trim() : null);
      const currency = text('currency')?.toUpperCase() ?? null;
      const timeZone = text('time_zone');
      const rawLocale = text('locale');
      const locale = rawLocale === null ? null : canonicalLocale(rawLocale);
      if (currency !== null && !isCurrency(currency)) {
        throw new UserError('Use an ISO 4217 currency code, such as EUR, USD, COP or MXN.', 'invalid', 'team.currency_invalid');
      }
      if (timeZone !== null && !isTimeZone(timeZone)) {
        throw new UserError('Use a time zone such as America/Bogota or Europe/Madrid.', 'invalid', 'team.time_zone_invalid');
      }
      if (rawLocale !== null && !locale) {
        throw new UserError('Use a language and country code such as es-CO, es-ES or en-US.', 'invalid', 'team.locale_invalid');
      }
      const before = (await teamRegion(services, team.id)).timeZone;
      await db.query('UPDATE teams SET currency = $2, time_zone = $3, locale = $4 WHERE id = $1', [team.id, currency, timeZone, locale]);
      // What the team scheduled goes at its hour in the new zone from its next run on.
      const after = (await teamRegion(services, team.id)).timeZone;
      if (after !== before) await retimeTeamSchedules(db, team.id, after);
      return c.json({ currency, time_zone: timeZone, locale });
    }),
  );

  // The audit log: an organization's for its admins, a team's for its leads.
  const auditQuery = (c: Ctx) => {
    const before = Number(c.req.query('before'));
    return Number.isInteger(before) && before > 0 ? before : undefined;
  };

  app.get(
    '/api/admin/orgs/:org/audit',
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const teamParam = c.req.query('team');
      const team = teamParam ? await findTeam(db, `${org.slug}/${teamParam}`).catch(() => null) : null;
      if (teamParam && !team) throw new UserError(NOT_FOUND, 'not_found', 'admin.not_found');
      return c.json(await listAudit(db, { organizationId: org.id, teamId: team?.id, before: auditQuery(c), ...auditFilters((n) => c.req.query(n)) }));
    }),
  );

  /**
   * The log as a CSV file, oldest first, with the same filters as the page, read a batch at a time (up to
   * AUDIT_EXPORT_MAX entries: x-more says there are more, narrow the dates). Taking it out is in the log too.
   */
  const auditCsv = async (c: Ctx, userId: string, scope: { organizationId: string; teamId?: string | undefined; name: string[] }) => {
    const filters: AuditFilters = auditFilters((n) => c.req.query(n));
    const input = { organizationId: scope.organizationId, teamId: scope.teamId, ...filters };
    const more = await auditExceeds(db, input);
    await audit(db, { organizationId: scope.organizationId, teamId: scope.teamId ?? null, actorId: userId, action: 'audit.export', details: { ...filters } });
    const columns = ['id', 'at', 'action', 'target', 'person', 'email', 'team', 'details'].map((name) => ({ name }));
    const locale = options.locale;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          let first = true;
          for await (const batch of auditBatches(db, input)) {
            const text = toCsv(
              columns,
              batch.map((e) => [e.id, e.at, e.action, e.target, e.actor?.name ?? '', e.actor?.email ?? '', e.team?.id ?? '', e.details]),
              locale,
            );
            // The header (and the byte order mark) once, at the top.
            controller.enqueue(encoder.encode(first ? text : text.slice(text.indexOf('\r\n') + 2)));
            first = false;
          }
          if (first) controller.enqueue(encoder.encode(toCsv(columns, [], locale)));
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });
    return c.body(stream, 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${csvFileName('activity', ...scope.name, new Date().toISOString().slice(0, 10))}"`,
      'cache-control': 'no-store',
      ...(more ? { 'x-more': '1' } : {}),
    });
  };

  app.get(
    '/api/admin/orgs/:org/audit.csv',
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const teamParam = c.req.query('team');
      const team = teamParam ? await findTeam(db, `${org.slug}/${teamParam}`).catch(() => null) : null;
      if (teamParam && !team) throw new UserError(NOT_FOUND, 'not_found', 'admin.not_found');
      return auditCsv(c, s.userId, { organizationId: org.id, teamId: team?.id, name: [org.slug, ...(team ? [team.slug] : [])] });
    }),
  );

  app.get(
    '/api/admin/teams/:org/:team/audit.csv',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return auditCsv(c, s.userId, { organizationId: team.organizationId, teamId: team.id, name: [team.organizationSlug, team.slug] });
    }),
  );

  app.get(
    '/api/admin/teams/:org/:team/audit',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await listAudit(db, { organizationId: team.organizationId, teamId: team.id, before: auditQuery(c), ...auditFilters((n) => c.req.query(n)) }));
    }),
  );

  // The team's datasets: leads review them and certify the ones whose rules they checked.
  app.get(
    '/api/admin/teams/:org/:team/datasets/:name',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await teamDataset(db, team.id, c.req.param('name') ?? ''));
    }),
  );

  // How the dataset's runs went: the last day, and the latest runs.
  app.get(
    '/api/admin/teams/:org/:team/datasets/:name/runs',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await datasetRuns(db, team.id, c.req.param('name') ?? ''));
    }),
  );

  app.put(
    '/api/admin/teams/:org/:team/datasets/:name/certified',
    audited('dataset.certify'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await setCertified(db, team.id, c.req.param('name') ?? '', s.userId);
      return c.json({ ok: true });
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/datasets/:name/certified',
    audited('dataset.uncertify'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await setCertified(db, team.id, c.req.param('name') ?? '', null);
      return c.json({ ok: true });
    }),
  );

  // How long dashboards are served a dataset's results before its query runs again.
  app.put(
    '/api/admin/teams/:org/:team/datasets/:name/cache',
    audited('dataset.cache'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const seconds = (await body(c))['seconds'];
      await setDatasetCache(db, team.id, c.req.param('name') ?? '', seconds === undefined ? null : seconds);
      return c.json({ seconds: seconds ?? null });
    }),
  );

  // A dataset no dashboard reads can be deleted or renamed.
  app.delete(
    '/api/admin/teams/:org/:team/datasets/:name',
    audited('dataset.delete'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await deleteDataset(db, team.id, c.req.param('name') ?? '');
      return c.json({ ok: true });
    }),
  );

  app.patch(
    '/api/admin/teams/:org/:team/datasets/:name',
    audited('dataset.rename'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const next = str(await body(c), 'name')?.trim() ?? '';
      await renameDataset(db, team.id, c.req.param('name') ?? '', next);
      return c.json({ ok: true, name: next });
    }),
  );

  // Guides for the assistant: the team's leads write them.
  app.get(
    '/api/admin/teams/:org/:team/guides/:name',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await readGuide(db, team.id, c.req.param('name') ?? ''));
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/guides',
    audited('guide.create'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const guide = { name: str(b, 'name') ?? '', description: str(b, 'description') ?? '', body: str(b, 'body') ?? '' };
      return c.json(await saveGuide(db, { teamId: team.id, userId: s.userId, guide }));
    }),
  );

  /** Notes for the team's guides the assistant proposed and their people confirmed: those waiting, and the last 90 days'. */
  app.get(
    '/api/admin/teams/:org/:team/guide-suggestions',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json({ pending: await listSuggestions(db, team.id, 'pending'), recent: await listSuggestions(db, team.id, 'all') });
    }),
  );

  /** A lead adds a suggestion to a guide ({ accept: true, guide?, text? }: as it is or changed) or rejects it ({ accept: false }). */
  app.post(
    '/api/admin/teams/:org/:team/guide-suggestions/:id',
    audited('guide.suggestion'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      return c.json({ suggestion: await decideSuggestion(db, { teamId: team.id, userId: s.userId }, c.req.param('id') ?? '', { accept: b['accept'], guide: b['guide'], text: b['text'] }) });
    }),
  );

  /** Changes the guide named in the path; a different name in the body renames it. */
  app.put(
    '/api/admin/teams/:org/:team/guides/:name',
    audited('guide.update'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const previous = c.req.param('name') ?? '';
      const guide = { name: str(b, 'name') ?? previous, description: str(b, 'description') ?? '', body: str(b, 'body') ?? '' };
      return c.json(await saveGuide(db, { teamId: team.id, userId: s.userId, guide, previous }));
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/guides/:name',
    audited('guide.delete'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await deleteGuide(db, team.id, c.req.param('name') ?? '');
      return c.json({ ok: true });
    }),
  );

  /**
   * Imports a skill folder: { files: [{ path, text }], replace }. Its SKILL.md
   * becomes the guide and the other text files come with it; replace swaps a
   * guide of the same name for the folder. Its body limit is larger (app.ts).
   */
  app.post(
    '/api/admin/teams/:org/:team/guides/import',
    // The files are kept with the guide: the log says which guide, and how many files came and stayed out.
    audited('guide.import', (r, b) => ({
      target: typeof r['name'] === 'string' ? r['name'] : '',
      details: { status: r['status'], replace: b['replace'] === true, files: r['files'], characters: r['characters'], skipped: Array.isArray(r['skipped']) ? r['skipped'].length : 0 },
    })),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const files = (Array.isArray(b['files']) ? (b['files'] as unknown[]) : []).filter(
        (f): f is { path: string; text: string } =>
          typeof f === 'object' && f !== null && typeof (f as { path?: unknown }).path === 'string' && typeof (f as { text?: unknown }).text === 'string',
      );
      return c.json(await importGuide(db, { teamId: team.id, userId: s.userId, files, replace: b['replace'] === true }));
    }),
  );

  // A guide's files: listed, read one (to view or download it) and delete one.
  app.get(
    '/api/admin/teams/:org/:team/guides/:name/files',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const name = c.req.param('name') ?? '';
      return c.json({ files: await listGuideFiles(db, team.id, name), removed: await removedGuideFiles(db, team.id, name) });
    }),
  );

  /** Lets the files removed from a guide come back with its next import. */
  app.delete(
    '/api/admin/teams/:org/:team/guides/:name/removed',
    audited('guide.files_allowed'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await allowRemovedFiles(db, { teamId: team.id, name: c.req.param('name') ?? '' }));
    }),
  );

  /** The guide as the skill folder it can be imported from, zipped. */
  app.get(
    '/api/admin/teams/:org/:team/guides/:name/zip',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const name = c.req.param('name') ?? '';
      const zip = await guideZip(db, team.id, name);
      return c.body(new Uint8Array(zip), 200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${name}.zip"`,
        'cache-control': 'no-store',
      });
    }),
  );

  app.get(
    '/api/admin/teams/:org/:team/guides/:name/files/:path{.+}',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await readGuideFile(db, team.id, c.req.param('name') ?? '', c.req.param('path') ?? ''));
    }),
  );

  /**
   * Searches one guide's instructions and files, as search_guides does for
   * the assistant but with more matches, and the words it looked for, so the
   * page can mark them in each line.
   */
  app.get(
    '/api/admin/teams/:org/:team/guides/:name/search',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const query = c.req.query('q') ?? '';
      const found = await searchGuides(db, team.id, { query, guide: c.req.param('name') ?? '', limit: GUIDE_ADMIN_MATCHES }, GUIDE_ADMIN_MATCHES);
      return c.json({ query, total: found.total, matches: found.matches, words: searchWords(query) });
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/guides/:name/files/:path{.+}',
    audited('guide.file_delete'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await deleteGuideFile(db, { teamId: team.id, userId: s.userId, name: c.req.param('name') ?? '', path: c.req.param('path') ?? '' });
      return c.json({ ok: true });
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/invitations',
    audited('invitation.create'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const role = roleOf(b['role']);
      await inviting(s.userId);
      const inv = await createInvitation(db, { email: str(b, 'email') ?? '', invitedBy: s.userId, target: { kind: 'team', teamId: team.id, role } });
      return c.json(await deliver(inv, s.name, { kind: 'team', team, role }));
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/invitations/:id/renew',
    audited('invitation.renew'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await inviting(s.userId);
      const inv = await renewInvitation(db, c.req.param('id') ?? '', { teamId: team.id }, s.userId);
      const role = ((await db.query<{ role: Role }>('SELECT role FROM invitations WHERE id = $1', [inv.id]))[0]?.role ?? 'viewer') as Role;
      return c.json(await deliver(inv, s.name, { kind: 'team', team, role }));
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/invitations/:id',
    audited('invitation.revoke'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await revokeInvitation(db, c.req.param('id') ?? '', { teamId: team.id });
      return c.json({ ok: true });
    }),
  );

  app.patch(
    '/api/admin/teams/:org/:team/members/:email',
    audited('member.role'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const email = c.req.param('email') ?? '';
      const member = await db.query('SELECT 1 FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND u.email = $2', [
        team.id,
        email.toLowerCase(),
      ]);
      // Changing a role never adds anyone: people join by invitation.
      if (!member.length) throw new UserError(`${email} is not a member of this team.`, 'not_found', 'member.not_in_team', { p1: email });
      await setMember(db, { team: teamRef(team), email, role: roleOf((await body(c))['role']) });
      return c.json({ ok: true });
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/members/:email',
    audited('member.remove'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await removeMember(db, { team: teamRef(team), email: c.req.param('email') ?? '' });
      return c.json({ ok: true });
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/areas',
    audited('area.create'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const area = await createArea(db, { team: teamRef(team), name: str(b, 'name') ?? '', ...(str(b, 'id') ? { slug: str(b, 'id')! } : {}) });
      return c.json({ id: area.slug, name: area.name });
    }),
  );

  app.patch(
    '/api/admin/teams/:org/:team/areas/:area',
    audited('area.rename'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await renameArea(db, { team: teamRef(team), area: c.req.param('area') ?? '', name: str(await body(c), 'name') ?? '' });
      return c.json({ ok: true });
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/areas/:area',
    audited('area.delete'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await deleteArea(db, { team: teamRef(team), area: c.req.param('area') ?? '' });
      return c.json({ ok: true });
    }),
  );

  app.put(
    '/api/admin/teams/:org/:team/areas/:area/members/:email',
    audited('area.member_add'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await addAreaMember(db, { team: teamRef(team), area: c.req.param('area') ?? '', email: c.req.param('email') ?? '' });
      return c.json({ ok: true });
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/areas/:area/members/:email',
    audited('area.member_remove'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await removeAreaMember(db, { team: teamRef(team), area: c.req.param('area') ?? '', email: c.req.param('email') ?? '' });
      return c.json({ ok: true });
    }),
  );

  // ---------------------------------------------------------------- channels

  /** The team's channels outside the platform, and whether its organization allows them. */
  app.get(
    '/api/admin/teams/:org/:team/channels',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json({ allowed: await channelsAllowed(db, team.id), channels: await listChannels(db, team.id) });
    }),
  );

  // Its address is a credential: the activity log keeps its kind and host, never the address.
  app.post(
    '/api/admin/teams/:org/:team/channels',
    audited('channel.create', (r) => ({ details: { kind: r['kind'], host: r['host'] } })),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      return c.json(await createChannel(services, team.id, s.userId, { name: b['name'], kind: b['kind'], url: b['url'] }));
    }),
  );

  // A new address or key, keeping the channel: the log keeps its host and whether its key changed, never either.
  app.put(
    '/api/admin/teams/:org/:team/channels/:id',
    audited('channel.update', (r) => ({ details: { host: r['host'], new_key: Boolean(r['signing_key']) } })),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      return c.json(await updateChannel(services, team.id, c.req.param('id') ?? '', { name: b['name'], url: b['url'], new_key: b['new_key'] }));
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/channels/:id',
    audited('channel.delete'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await removeChannel(db, team.id, c.req.param('id') ?? ''));
    }),
  );

  /** Posts a test to a channel: whether it got there. */
  app.post(
    '/api/admin/teams/:org/:team/channels/:id/test',
    audited('channel.test'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const id = c.req.param('id') ?? '';
      if (!(await listChannels(db, team.id)).some((ch) => ch.id === id)) throw new UserError('There is no such channel in this team.', 'not_found', 'channel.not_found');
      const ok = await postToChannel(
        services,
        id,
        channelTestNotice({ team: teamRef(team), teamName: team.name, by: s.name, url: `${options.publicUrl}/admin/t/${teamRef(team)}?tab=channels` }, await teamRegion(services, team.id)),
      );
      return c.json({ ok, ...(ok ? {} : { error: (await listChannels(db, team.id)).find((ch) => ch.id === id)?.last_error ?? null }) });
    }),
  );

  // --------------------------------------------------------------- scheduled

  /** Who reads what in the last 30 or 90 days: dashboards, datasets no dashboard reads, members who no longer sign in. */
  app.get(
    '/api/admin/teams/:org/:team/usage',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await readership(db, team, c.req.query('days') === '90' ? 90 : 30));
    }),
  );

  /**
   * Archives a dashboard of this team from its usage list, whichever team the person has open: as a lead of
   * it, under the same rules (a team or area dashboard, or one whose owner left).
   */
  app.post(
    '/api/admin/teams/:org/:team/dashboards/:name/archive',
    audited('dashboard.archive', (r) => ({ details: { title: r['title'] } })),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const lead = {
        userId: s.userId,
        email: s.email,
        userName: s.name,
        teamId: team.id,
        teamSlug: team.slug,
        teamName: team.name,
        organizationId: team.organizationId,
        organizationSlug: team.organizationSlug,
        role: 'lead' as const,
      };
      return c.json(await new Dashboards(services, lead).archive(c.req.param('name') ?? ''));
    }),
  );

  /** Everything the team has scheduled: deliveries and alerts, questions for the analysis assistant, extracts. */
  app.get(
    '/api/admin/teams/:org/:team/scheduled',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await teamScheduled(db, team.id));
    }),
  );

  // A lead pauses, resumes or deletes any of them, as from its dashboard or its author's page.
  for (const [kind, path, action] of [
    ['delivery', 'deliveries', 'schedule'],
    ['investigation', 'investigations', 'investigation'],
  ] as const) {
    app.patch(
      `/api/admin/teams/:org/:team/scheduled/${path}/:id`,
      audited(`${action}.update`),
      guarded(async (c, s) => {
        const team = await managedTeam(c, s.userId);
        const paused = (await body(c))['paused'];
        if (typeof paused !== 'boolean') throw new UserError('paused must be true or false.', 'invalid', 'schedule.bad_paused');
        return c.json(await setScheduledPaused(services, team.id, kind, c.req.param('id') ?? '', paused));
      }),
    );
    app.delete(
      `/api/admin/teams/:org/:team/scheduled/${path}/:id`,
      audited(`${action}.delete`),
      guarded(async (c, s) => {
        const team = await managedTeam(c, s.userId);
        return c.json(await removeScheduled(db, team.id, kind, c.req.param('id') ?? ''));
      }),
    );
  }

  // ----------------------------------------------------------------- plugins

  for (const [method, enabled] of [
    ['put', true],
    ['delete', false],
  ] as const) {
    app[method](
      '/api/admin/teams/:org/:team/plugins/:plugin',
      audited(enabled ? 'plugin.enable' : 'plugin.disable'),
      guarded(async (c, s) => {
        const team = await managedTeam(c, s.userId);
        await setPluginEnabled(db, services.plugins, { team: teamRef(team), plugin: c.req.param('plugin') ?? '', enabled });
        return c.json({ ok: true });
      }),
    );
  }
}
