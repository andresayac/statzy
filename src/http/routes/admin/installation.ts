import { findOrganization } from '../../../access.js';
import { createOrganization, listPeople } from '../../../admin.js';
import { serverCodeRuns } from '../../../connectors/kinds.js';
import { pluginTexts } from '../../../plugins.js';
import { addsOf, installedOnDisk, installedRecords, installPlugin, readGallery, removePlugin, type Gallery } from '../../../plugin-gallery.js';
import { createPasswordReset } from '../../../access.js';
import { UserError } from '../../../errors.js';
import { audit } from '../../../audit.js';
import { body, str, type ApiApp } from '../../kit.js';
import type { AdminContext } from './context.js';

/** Administration of the installation: its administrators, organizations, mail, plugins from the gallery and settings that apply to everyone. */
export function installationAdminRoutes(app: ApiApp, k: AdminContext) {
  const { services, options, db, guarded, needInstallationAdmin, audited, unaudited } = k;

  /** An entry in every organization's activity: what the installation admin did affects them all. */
  const auditEverywhere = async (actorId: string, action: string, target: string, details: Record<string, unknown>) => {
    for (const o of await db.query<{ id: string }>('SELECT id FROM organizations')) await audit(db, { organizationId: o.id, actorId, action, target, details });
  };

  const pluginSetup = () => {
    if (!services.pluginSetup) throw new UserError('Plugins are not managed from here in this installation.', 'invalid', 'gallery.unmanaged');
    return services.pluginSetup;
  };

  /**
   * The plugins of the installation and of its gallery. What was installed or
   * removed since the server started is told apart: it loads at the next start.
   */
  app.get(
    '/api/admin/plugins',
    guarded(async (c, s) => {
      await needInstallationAdmin(s.userId);
      const setup = pluginSetup();
      const loaded = services.plugins.list();
      const records = installedRecords(setup.installedDir);
      const onDisk = installedOnDisk(setup.installedDir);
      let gallery: Gallery | null = null;
      let galleryError: string | null = null;
      if (setup.gallery) {
        try {
          gallery = await readGallery(setup.gallery, { forList: true });
        } catch (err) {
          galleryError = err instanceof UserError ? err.message : 'The gallery could not be read.';
        }
      }
      const statusOf = (name: string, version: string) => {
        const p = loaded.find((x) => x.name === name);
        if (p && p.source !== 'installed') return 'shipped';
        const have = records.find((r) => r.name === name)?.version ?? (onDisk.includes(name) ? p?.version : undefined);
        return have === undefined ? 'available' : have === version ? 'installed' : 'update';
      };
      return c.json({
        installed: loaded.map((p) => ({
          name: p.name,
          version: p.version,
          title: p.title,
          description: p.description,
          texts: pluginTexts(p),
          source: p.source ?? 'shipped',
          adds: addsOf(p),
          server: Boolean(p.server),
          server_runs: Boolean(p.server) && serverCodeRuns(p.name),
          // Installed from a gallery and gone from the folder: it goes at the next start.
          removed: p.source === 'installed' && !onDisk.includes(p.name),
          // On disk in another version than the one running: the other loads at the next start.
          next_version: p.source === 'installed' ? (records.find((r) => r.name === p.name && r.version !== p.version)?.version ?? null) : null,
        })),
        // Installed since the server started: they load at the next start.
        // Or there when it started, and skipped: why, from the server's reading of it.
        pending: onDisk
          .filter((n) => !loaded.some((p) => p.name === n))
          .map((n) => ({ name: n, version: records.find((r) => r.name === n)?.version ?? '', skipped: services.plugins.skipped(n) ?? null })),
        gallery: setup.gallery
          ? {
              url: gallery?.url ?? setup.gallery,
              error: galleryError,
              problems: gallery?.problems ?? [],
              plugins: (gallery?.plugins ?? []).map((p) => ({ ...p, status: statusOf(p.name, p.version) })),
            }
          : null,
        server_plugins: setup.serverPlugins,
      });
    }),
  );

  app.post(
    '/api/admin/plugins/install',
    unaudited('recorded in every organization by the handler: a plugin of the installation affects them all'),
    guarded(async (c, s) => {
      await needInstallationAdmin(s.userId);
      const setup = pluginSetup();
      if (!setup.gallery) throw new UserError('This installation has no gallery (PLUGIN_GALLERY).', 'invalid', 'gallery.off');
      const b = await body(c);
      const name = str(b, 'name') ?? '';
      const done = await installPlugin({
        gallery: await readGallery(setup.gallery),
        name,
        shippedDir: setup.shippedDir,
        installedDir: setup.installedDir,
        upgrade: b['upgrade'] === true,
      });
      await auditEverywhere(s.userId, 'plugin.install', done.name, { version: done.version, ...(done.replaced ? { replaced: done.replaced } : {}), server: done.server });
      return c.json({ ...done, server_runs: done.server && setup.serverPlugins.includes(done.name) });
    }),
  );

  app.delete(
    '/api/admin/plugins/:name',
    unaudited('recorded in every organization by the handler: a plugin of the installation affects them all'),
    guarded(async (c, s) => {
      await needInstallationAdmin(s.userId);
      const setup = pluginSetup();
      const name = c.req.param('name') ?? '';
      removePlugin({ name, installedDir: setup.installedDir });
      await auditEverywhere(s.userId, 'plugin.remove', name, {});
      return c.json({ ok: true });
    }),
  );

  app.get(
    '/api/admin/installation',
    guarded(async (c, s) => {
      await needInstallationAdmin(s.userId);
      const orgs = await db.query<{ slug: string; name: string; teams: number; admins: string[] | null }>(
        `SELECT o.slug, o.name,
                (SELECT count(*)::int FROM teams t WHERE t.organization_id = o.id) AS teams,
                (SELECT array_agg(u.name ORDER BY u.name) FROM organization_admins a JOIN users u ON u.id = a.user_id
                  WHERE a.organization_id = o.id) AS admins
           FROM organizations o ORDER BY o.name`,
      );
      return c.json({
        organizations: orgs.map((o) => ({ id: o.slug, name: o.name, teams: o.teams, admins: o.admins ?? [] })),
        people: await listPeople(db),
        mail: Boolean(options.mailer),
      });
    }),
  );

  app.post(
    '/api/admin/organizations',
    // A new organization: its entry goes to its own log.
    audited('organization.create', async (r) => {
      const org = typeof r['id'] === 'string' ? await findOrganization(db, r['id']).catch(() => null) : null;
      return org ? { organizations: [org.id] } : {};
    }),
    guarded(async (c, s) => {
      await needInstallationAdmin(s.userId);
      const b = await body(c);
      const org = await createOrganization(db, { name: str(b, 'name') ?? '', ...(str(b, 'id') ? { slug: str(b, 'id')! } : {}) });
      return c.json({ id: org.slug, name: org.name });
    }),
  );

  /** A one-time link to set a new password, for installations without email. */
  app.post(
    '/api/admin/people/reset-link',
    // A reset link is installation-wide; it is recorded in every organization the person belongs to. For someone
    // in none (another installation admin), in those of the admin who made it: the link lets them set that password.
    audited('person.reset_link', async (_r, b, actorId) => {
      if (typeof b['email'] !== 'string') return {};
      const organizationsOf = async (where: string, value: string) =>
        (
          await db.query<{ id: string }>(
            `SELECT DISTINCT o.id FROM users u
               JOIN organizations o ON o.id IN (
                 SELECT t.organization_id FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = u.id
                 UNION SELECT a.organization_id FROM organization_admins a WHERE a.user_id = u.id)
              WHERE ${where} = $1`,
            [value],
          )
        ).map((o) => o.id);
      const ofPerson = await organizationsOf('u.email', b['email'].trim().toLowerCase());
      return { organizations: ofPerson.length ? ofPerson : await organizationsOf('u.id', actorId) };
    }),
    guarded(async (c, s) => {
      await needInstallationAdmin(s.userId);
      const email = str(await body(c), 'email') ?? '';
      const reset = await createPasswordReset(db, email);
      if (!reset) throw new UserError(`Nobody has the email ${email}.`, 'not_found', 'person.not_found', { p1: email });
      return c.json({ email: reset.email, url: `${options.publicUrl}/reset/${reset.token}`, expires_at: reset.expiresAt.toISOString() });
    }),
  );
}
