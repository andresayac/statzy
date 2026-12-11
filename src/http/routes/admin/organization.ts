import { beyondOrganization, createTeam, organizationAdminView, renameTeam } from '../../../admin.js';
import { canManageOrganization, createInvitation, isInstallationAdmin, listInvitations, renewInvitation, revokeInvitation } from '../../../access.js';
import { UserError } from '../../../errors.js';
import { parseDomains } from '../../../schedules/outside.js';
import { deleteDesignSystem, listDesignSystems, saveDesignSystem } from '../../../design-systems.js';
import { removeSso, saveSso, SSO_CALLBACK_PATH, ssoSettings } from '../../../sso.js';
import { addDomain, listDomains, removeDomain, verifyDomain } from '../../../domains.js';
import { sessionLimitsOf, setSessionLimits } from '../../../session-limits.js';
import { serviceProvider } from '../../../saml.js';
import { createScimToken, removeScimToken, scimStatus } from '../../../scim.js';
import { SCIM_PATH } from '../../scim.js';
import { body, str, type ApiApp } from '../../kit.js';
import { clearTwoFactor } from '../../../two-factor.js';
import { retentionOf, setRetention } from '../../../retention.js';
import { designFromImage } from '../../../design-from-image.js';
import { flag, type AdminContext } from './context.js';
import { auditSinkStatus, removeAuditSink, setAuditSink } from '../../../audit-sink.js';

/** Administration of an organization: its teams, administrators, invitations, sign-in rules, the assistant's providers and models, spending and the activity log. */
export function organizationAdminRoutes(app: ApiApp, k: AdminContext) {
  const { services, options, db, pool, guarded, managedTeam, managedOrganization, inviting, deliver, audited, unaudited } = k;

  app.get(
    '/api/admin/orgs/:org',
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      // Its settings in one row, and the rest read at once: none depends on another.
      const [[settings], view, invitations, retention, sessions, [shareLinks], designSystems, domains, canVerifyByHand, sso, scim, [outside]] = await Promise.all([
        db.query<{ share_links: boolean; channels_allowed: boolean; usage_names: boolean; require_two_factor: boolean; delivery_domains: string[] }>(
          'SELECT share_links, channels_allowed, usage_names, require_two_factor, delivery_domains FROM organizations WHERE id = $1',
          [org.id],
        ),
        organizationAdminView(db, org.id),
        listInvitations(db, { organizationId: org.id }),
        retentionOf(db, org.id),
        sessionLimitsOf(db, org.id),
        db.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM share_links l JOIN teams t ON t.id = l.team_id
            WHERE t.organization_id = $1 AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > now())`,
          [org.id],
        ),
        listDesignSystems(db, org.id),
        listDomains(db, org.id),
        isInstallationAdmin(db, s.userId),
        ssoSettings(db, org.id, options.publicUrl),
        scimStatus(db, org.id),
        db.query<{ n: number }>(
          `SELECT count(DISTINCT g.email)::int AS n FROM dashboard_schedule_guests g
             JOIN dashboard_schedules s ON s.id = g.schedule_id
             JOIN dashboards d ON d.id = s.dashboard_id
             JOIN teams t ON t.id = d.team_id
            WHERE t.organization_id = $1`,
          [org.id],
        ),
      ]);
      return c.json({
        id: org.slug,
        name: org.name,
        ...view,
        invitations,
        mail: Boolean(options.mailer),
        share_links: settings?.share_links ?? false,
        // Whether its teams may post outside the platform (Slack, Teams, a webhook).
        channels: settings?.channels_allowed ?? false,
        // Whether its teams' leads see who read each dashboard, or counts only.
        usage_names: settings?.usage_names ?? false,
        // How long it keeps assistant conversations, the query log and the activity log.
        retention,
        // Members who sign in with a password also need a code from an app.
        require_two_factor: settings?.require_two_factor ?? false,
        // How long a session may go unused, and how long a personal token may last.
        sessions,
        active_share_links: shareLinks?.n ?? 0,
        delivery_domains: settings?.delivery_domains ?? [],
        design_systems: designSystems,
        // Themes plugins offer: an admin adds one as a design system of the organization, a copy it can then change.
        plugin_themes: services.plugins.themes().map((t) => ({
          plugin: t.plugin,
          plugin_title: t.pluginTitle,
          id: t.id,
          name: t.name,
          description: t.description ?? '',
          tokens: t.tokens,
          texts: t.texts,
          plugin_texts: t.pluginTexts,
        })),
        // Email domains it showed are its own (or is showing), and whether this person may accept one without DNS.
        domains,
        can_verify_by_hand: canVerifyByHand,
        sso,
        sso_redirect_uri: `${options.publicUrl}${SSO_CALLBACK_PATH}`,
        // What the installation is for a SAML provider, to give it before anything is saved.
        sso_service_provider: serviceProvider(options.publicUrl),
        // The directory (SCIM): where it reaches the platform, its token, and the people and groups it keeps.
        scim: { url: `${options.publicUrl.replace(/\/+$/, '')}${SCIM_PATH}`, ...scim },
        // Addresses outside the teams that deliveries go to now, in the approved domains or not.
        outside_recipients: outside?.n ?? 0,
      });
    }),
  );

  // Email domains scheduled deliveries may go to outside the team. Removing one stops
  // its addresses getting them (they stay listed, and get them again if it comes back).
  app.put(
    '/api/admin/orgs/:org/delivery-domains',
    audited('org.delivery_domains'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const domains = parseDomains((await body(c))['domains']);
      await db.query('UPDATE organizations SET delivery_domains = $2 WHERE id = $1', [org.id, domains]);
      return c.json({ domains });
    }),
  );

  // Email domains: added with the TXT record that shows they are the organization's, then verified.
  app.post(
    '/api/admin/orgs/:org/domains',
    // As the organization keeps it: lower case, without spaces or @.
    audited('domain.add', (r) => (typeof r['domain'] === 'string' ? { target: r['domain'] } : {})),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      return c.json(await addDomain(db, org.id, s.userId, (await body(c))['domain']));
    }),
  );

  // By its TXT record; or, for an installation admin, by hand (a domain with no public DNS).
  app.post(
    '/api/admin/orgs/:org/domains/:domain/verify',
    audited('domain.verify'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const byHand = (await body(c))['by_hand'] === true;
      if (byHand && !(await isInstallationAdmin(db, s.userId))) {
        throw new UserError('Only an installation admin accepts a domain without its TXT record.', 'forbidden', 'domain.by_hand');
      }
      return c.json(await verifyDomain(db, org.id, s.userId, c.req.param('domain') ?? '', byHand));
    }),
  );

  app.delete(
    '/api/admin/orgs/:org/domains/:domain',
    audited('domain.remove'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await removeDomain(db, org.id, c.req.param('domain') ?? '');
      return c.json({ ok: true });
    }),
  );

  // Single sign-on: the organization's identity provider for its email domains. Saving checks that the provider answers.
  app.put(
    '/api/admin/orgs/:org/sso',
    audited('org.sso'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      return c.json(await saveSso(db, pool.box, { organizationId: org.id, userId: s.userId, input: await body(c), publicUrl: options.publicUrl }));
    }),
  );

  app.delete(
    '/api/admin/orgs/:org/sso',
    audited('org.sso_removed'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await removeSso(db, org.id);
      return c.json({ ok: true });
    }),
  );

  // The directory's token (SCIM): a new one replaces the one it had, and is shown once.
  app.post(
    '/api/admin/orgs/:org/scim-token',
    audited('org.scim_token'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      return c.json(await createScimToken(db, org.id, s.userId));
    }),
  );

  // Without a token the directory reaches nothing; the people it created stay as they are.
  app.delete(
    '/api/admin/orgs/:org/scim-token',
    audited('org.scim_token_removed'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await removeScimToken(db, org.id);
      return c.json({ ok: true });
    }),
  );

  // Design systems: the organization's colors, type and styles. Its admins define them; each team picks its default.
  app.post(
    '/api/admin/orgs/:org/design-systems',
    audited('design.create'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const b = await body(c);
      return c.json(await saveDesignSystem(db, { organizationId: org.id, userId: s.userId, name: b['name'], tokens: b['tokens'] }));
    }),
  );

  // A design system from a picture of a report or page: the assistant reads its style, an admin reviews it (nothing is saved).
  app.post(
    '/api/admin/orgs/:org/design-systems/from-image',
    unaudited('only proposes a design from a picture; saving it is design.create'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const image = new Uint8Array(await c.req.arrayBuffer());
      return c.json(
        await designFromImage(services, { organizationId: org.id, userId: s.userId, image, language: c.req.query('language') ?? options.locale }, options.model),
      );
    }),
  );

  app.put(
    '/api/admin/orgs/:org/design-systems/:id',
    audited('design.update'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const b = await body(c);
      return c.json(await saveDesignSystem(db, { organizationId: org.id, userId: s.userId, id: c.req.param('id') ?? '', name: b['name'], tokens: b['tokens'] }));
    }),
  );

  app.delete(
    '/api/admin/orgs/:org/design-systems/:id',
    audited('design.delete'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await deleteDesignSystem(db, org.id, c.req.param('id') ?? '');
      return c.json({ ok: true });
    }),
  );

  // Share links: an organization admin turns them off for every team; the links stop working while they are off.
  app.put(
    '/api/admin/orgs/:org/share-links',
    audited('org.share_links'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const enabled = flag((await body(c))['enabled'], 'enabled');
      await db.query('UPDATE organizations SET share_links = $2 WHERE id = $1', [org.id, enabled]);
      return c.json({ enabled });
    }),
  );

  // Channels outside the platform: off until an organization admin lets its teams post there.
  app.put(
    '/api/admin/orgs/:org/channels',
    audited('org.channels'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const allowed = flag((await body(c))['allowed'], 'allowed');
      await db.query('UPDATE organizations SET channels_allowed = $2 WHERE id = $1', [org.id, allowed]);
      return c.json({ allowed });
    }),
  );

  // The activity log sent elsewhere as it grows: where, how far it got, and the key that signs each post.
  app.get(
    '/api/admin/orgs/:org/audit-sink',
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      return c.json({ sink: await auditSinkStatus(services, org.id) });
    }),
  );
  app.put(
    '/api/admin/orgs/:org/audit-sink',
    // Its host only: the address may hold a secret, and the signing key is never kept in the log.
    audited('org.audit_sink', (r) => ({ details: { host: r['host'] } })),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      return c.json(await setAuditSink(services, org.id, (await body(c))['url'], s.userId));
    }),
  );
  app.delete(
    '/api/admin/orgs/:org/audit-sink',
    audited('org.audit_sink_removed'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await removeAuditSink(services, org.id);
      return c.json({ ok: true });
    }),
  );

  // Who read what: readers' names for the teams' leads, or counts only (the default).
  app.put(
    '/api/admin/orgs/:org/usage-names',
    audited('org.usage_names'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const on = flag((await body(c))['on'], 'on');
      await db.query('UPDATE organizations SET usage_names = $2 WHERE id = $1', [org.id, on]);
      return c.json({ on });
    }),
  );

  // Two-step sign-in: an organization admin requires it of the members who sign in with a password.
  app.put(
    '/api/admin/orgs/:org/two-factor',
    audited('org.two_factor'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const required = flag((await body(c))['required'], 'required');
      const [before] = await db.query<{ required: boolean }>('SELECT require_two_factor AS required FROM organizations WHERE id = $1', [org.id]);
      await db.query('UPDATE organizations SET require_two_factor = $2 WHERE id = $1', [org.id, required]);
      if (required && !before?.required) {
        // Sessions opened with a password alone end when it starts to be required: the next sign-in asks for a code,
        // or sets it up. Not the admin's own, who is setting it now and sets theirs up at their next sign-in.
        await db.query(
          `DELETE FROM sessions WHERE user_id IN (
             SELECT u.id FROM users u
              WHERE u.totp_enabled_at IS NULL AND u.password_hash IS NOT NULL AND u.id <> $2
                AND (EXISTS (SELECT 1 FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = u.id AND t.organization_id = $1)
                     OR EXISTS (SELECT 1 FROM organization_admins a WHERE a.user_id = u.id AND a.organization_id = $1)))`,
          [org.id, s.userId],
        );
      }
      return c.json({ required });
    }),
  );

  // How long a session of the organization's people may go unused, and how long their personal tokens may last.
  app.put(
    '/api/admin/orgs/:org/sessions',
    // Limits are no secret, though one is named after tokens: the log has what was set, and how many tokens it shortened.
    audited('org.sessions', (r, b) => ({
      details: {
        ...('idle_hours' in b ? { idle_hours: r['idle_hours'] } : {}),
        ...('token_max_days' in b ? { token_max_days: r['token_max_days'] } : {}),
        ...(r['tokens_shortened'] ? { tokens_shortened: r['tokens_shortened'] } : {}),
      },
    })),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      return c.json(await setSessionLimits(db, org.id, await body(c)));
    }),
  );

  // How long the organization keeps what its people asked and did.
  app.put(
    '/api/admin/orgs/:org/retention',
    audited('org.retention'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      return c.json(await setRetention(db, org.id, await body(c)));
    }),
  );

  // Someone who lost their phone and their recovery codes: an organization admin takes two-step sign-in off them.
  app.delete(
    '/api/admin/teams/:org/:team/members/:email/two-factor',
    audited('member.two_factor_reset'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      if (!(await canManageOrganization(db, s.userId, team.organizationId))) {
        throw new UserError('Only an admin of the organization takes two-step sign-in off someone.', 'forbidden', 'two_factor.admin_only');
      }
      const email = (c.req.param('email') ?? '').trim().toLowerCase();
      const [member] = await db.query<{ id: string }>(
        'SELECT u.id FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND lower(u.email) = $2',
        [team.id, email],
      );
      if (!member) throw new UserError(`${email} is not a member of this team.`, 'not_found', 'member.not_in_team', { p1: email });
      // Two-step sign-in guards every organization the person works in: only an installation admin takes it off someone who is not this one's alone.
      if (!(await isInstallationAdmin(db, s.userId)) && (await beyondOrganization(db, member.id, team.organizationId))) {
        throw new UserError(
          `${email} also belongs to another organization, or administers the installation: only an installation admin takes two-step sign-in off them.`,
          'forbidden',
          'two_factor.not_theirs',
          { p1: email },
        );
      }
      await clearTwoFactor(db, member.id);
      return c.json({ ok: true });
    }),
  );

  app.post(
    '/api/admin/orgs/:org/teams',
    audited('team.create'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const b = await body(c);
      const team = await createTeam(db, { organization: org.slug, name: str(b, 'name') ?? '', ...(str(b, 'id') ? { slug: str(b, 'id')! } : {}) });
      return c.json({ id: team.slug, name: team.name, ref: team.ref });
    }),
  );

  app.patch(
    '/api/admin/orgs/:org/teams/:team',
    audited('team.rename'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const b = await body(c);
      const team = await renameTeam(db, {
        team: `${org.slug}/${c.req.param('team')}`,
        ...(str(b, 'id') !== undefined ? { slug: str(b, 'id')! } : {}),
        ...(str(b, 'name') !== undefined ? { name: str(b, 'name')! } : {}),
      });
      return c.json({ id: team.slug, name: team.name, ref: team.ref });
    }),
  );

  app.post(
    '/api/admin/orgs/:org/invitations',
    audited('invitation.create'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await inviting(s.userId);
      const inv = await createInvitation(db, {
        email: str(await body(c), 'email') ?? '',
        invitedBy: s.userId,
        target: { kind: 'organization', organizationId: org.id },
      });
      return c.json(await deliver(inv, s.name, { kind: 'organization', organization: org.name }));
    }),
  );

  app.post(
    '/api/admin/orgs/:org/invitations/:id/renew',
    audited('invitation.renew'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await inviting(s.userId);
      const inv = await renewInvitation(db, c.req.param('id') ?? '', { organizationId: org.id }, s.userId);
      return c.json(await deliver(inv, s.name, { kind: 'organization', organization: org.name }));
    }),
  );

  app.delete(
    '/api/admin/orgs/:org/invitations/:id',
    audited('invitation.revoke'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await revokeInvitation(db, c.req.param('id') ?? '', { organizationId: org.id });
      return c.json({ ok: true });
    }),
  );
}
