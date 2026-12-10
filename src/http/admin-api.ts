import { findTeam } from '../admin.js';
import { findOrganization } from '../access.js';
import type { McpServices } from '../mcp.js';
import { adminAction, audit, redact } from '../audit.js';
import { body, type ApiApp, type Ctx } from './kit.js';
import { adminContext, type AdminApiOptions } from './routes/admin/context.js';
import { installationAdminRoutes } from './routes/admin/installation.js';
import { organizationAdminRoutes } from './routes/admin/organization.js';
import { assistantAdminRoutes } from './routes/admin/assistant.js';
import { teamAdminRoutes } from './routes/admin/team.js';
import { dataAdminRoutes } from './routes/admin/data.js';

/**
 * Administration API. Installation admins manage organizations and people,
 * organization admins their teams, team leads their team. Anything a person
 * cannot manage answers 404, so it does not reveal what exists.
 */

export type { AdminApiOptions };

/** The administration's routes: the audit of every change, then each area's routes in routes/admin/. */
export function adminRoutes(app: ApiApp, services: McpServices, options: AdminApiOptions) {
  const db = services.db;
  const session = (c: Ctx) => c.get('session') ?? null;

  // Every administration change that worked goes to the audit log.
  app.use('/api/admin/*', async (c, next) => {
    const found = c.req.method === 'GET' ? null : adminAction(c.req.method, c.req.path);
    // Where it happens is resolved before the change: renaming a team's id
    // would otherwise leave the path naming a team that no longer exists.
    let organizationIds: string[] = [];
    let teamId: string | null = null;
    if (found?.org && found.team) {
      const team = await findTeam(db, `${found.org}/${found.team}`).catch(() => null);
      if (team) organizationIds = [team.organizationId];
      teamId = team?.id ?? null;
    } else if (found?.org) {
      const org = await findOrganization(db, found.org).catch(() => null);
      if (org) organizationIds = [org.id];
    }
    await next();
    if (!found || c.res.status >= 400) return;
    const s = session(c);
    if (!s) return;
    const b = await body(c);
    if (found.action === 'organization.create') {
      const slug = ((await c.res.clone().json().catch(() => ({}))) as { id?: string }).id;
      const org = slug ? await findOrganization(db, slug).catch(() => null) : null;
      if (org) organizationIds = [org.id];
    } else if (found.action === 'person.reset_link' && typeof b['email'] === 'string') {
      // A reset link is installation-wide; it is recorded in every organization the person belongs to.
      organizationIds = (
        await db.query<{ id: string }>(
          `SELECT DISTINCT o.id FROM users u
             JOIN organizations o ON o.id IN (
               SELECT t.organization_id FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = u.id
               UNION SELECT a.organization_id FROM organization_admins a WHERE a.user_id = u.id)
            WHERE u.email = $1`,
          [b['email'].trim().toLowerCase()],
        )
      ).map((r) => r.id);
    }
    // What it acts on: named in the path, or for something new, its name or email.
    let named = typeof b['name'] === 'string' ? b['name'] : typeof b['email'] === 'string' ? b['email'] : typeof b['domain'] === 'string' ? b['domain'] : '';
    let details = redact(b) as Record<string, unknown>;
    if (found.action === 'page.allow') {
      // The log names the dashboard whose page was allowed, and what it may reach.
      const r = (await c.res.clone().json().catch(() => ({}))) as { dashboard?: string | null; sites?: string[]; files?: number };
      named = r.dashboard ?? '';
      found.target = '';
      details = { sites: r.sites ?? [], files: r.files };
    }
    if (found.action === 'domain.add') {
      // As the organization keeps it: lower case, without spaces or @.
      named = ((await c.res.clone().json().catch(() => ({}))) as { domain?: string }).domain ?? named;
    }
    if (found.action === 'org.sessions') {
      // Limits are no secret, though one is named after tokens: the log has what was set, and how many tokens it shortened.
      const r = (await c.res.clone().json().catch(() => ({}))) as { idle_hours?: number; token_max_days?: number | null; tokens_shortened?: number };
      details = {
        ...('idle_hours' in b ? { idle_hours: r.idle_hours } : {}),
        ...('token_max_days' in b ? { token_max_days: r.token_max_days } : {}),
        ...(r.tokens_shortened ? { tokens_shortened: r.tokens_shortened } : {}),
      };
    }
    if (found.action === 'guide.import') {
      // The files are kept with the guide: the log says which guide, and how many files came and stayed out.
      const r = (await c.res.clone().json().catch(() => ({}))) as { name?: string; status?: string; files?: number; characters?: number; skipped?: unknown[] };
      named = r.name ?? '';
      details = { status: r.status, replace: b['replace'] === true, files: r.files, characters: r.characters, skipped: r.skipped?.length ?? 0 };
    }
    for (const organizationId of organizationIds) {
      await audit(db, {
        organizationId,
        teamId,
        actorId: s.userId,
        action: found.action,
        target: found.target || named || found.team || found.org || '',
        details,
      });
    }
  });

  const k = adminContext(services, options);
  installationAdminRoutes(app, k);
  organizationAdminRoutes(app, k);
  assistantAdminRoutes(app, k);
  teamAdminRoutes(app, k);
  dataAdminRoutes(app, k);
}
