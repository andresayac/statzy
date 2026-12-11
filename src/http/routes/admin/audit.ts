import type { MiddlewareHandler } from 'hono';
import { audit, redact } from '../../../audit.js';
import { findTeam } from '../../../admin.js';
import { findOrganization } from '../../../access.js';
import type { Db } from '../../../db.js';
import { body, type Ctx, type Vars } from '../../kit.js';

/**
 * The activity log of administration, declared on each route that changes
 * something: `audited('team.create')` records the change once it worked, and
 * `unaudited('why')` says why a route records nothing. A test walks the app's
 * routes and fails when a changing route has neither.
 */

const TAG = Symbol.for('statzy.audit');

type Tag = { action: string } | { why: string };
type Tagged = MiddlewareHandler<Vars> & { [TAG]?: Tag };

/** What a route adds to its entry, read from its answer and the request: where else it goes, what it names, its details. */
export interface AuditEntry {
  /** The organizations it goes to, when the path names none (or not the right one). */
  organizations?: string[];
  /** What it acts on, in place of the names in the path. */
  target?: string;
  /** Its details, in place of the request's body without its secrets. */
  details?: Record<string, unknown>;
}
export type AuditHow = (answer: Record<string, unknown>, body: Record<string, unknown>, actorId: string) => AuditEntry | Promise<AuditEntry>;

/** What a route's path names: its organization, its team, and the rest of its parameters in order (what it acts on). */
function namesOf(c: Ctx): { org: string | null; team: string | null; target: string } {
  const names = [...c.req.routePath.matchAll(/:(\w+)/g)].map((m) => m[1]!);
  const value = (name: string) => c.req.param(name) ?? '';
  return {
    org: names.includes('org') ? value('org') : null,
    team: names.includes('team') ? value('team') : null,
    target: names
      .filter((n) => n !== 'org' && n !== 'team')
      .map(value)
      .join(' / '),
  };
}

export function auditing(db: Db) {
  /** Records the change in the activity log of the organization it happens in, after it worked. */
  const audited = (action: string, how?: AuditHow): MiddlewareHandler<Vars> => {
    const handler: Tagged = async (c, next) => {
      const where = namesOf(c);
      // Where it happens is resolved before the change: renaming a team's id
      // would otherwise leave the path naming a team that no longer exists.
      let organizationIds: string[] = [];
      let teamId: string | null = null;
      if (where.org && where.team) {
        const team = await findTeam(db, `${where.org}/${where.team}`).catch(() => null);
        if (team) organizationIds = [team.organizationId];
        teamId = team?.id ?? null;
      } else if (where.org) {
        const org = await findOrganization(db, where.org).catch(() => null);
        if (org) organizationIds = [org.id];
      }
      await next();
      if (c.res.status >= 400) return;
      const s = c.get('session');
      if (!s) return;
      const b = await body(c);
      // What it acts on: named in the path, or for something new, its name or email.
      let target = where.target;
      let named = typeof b['name'] === 'string' ? b['name'] : typeof b['email'] === 'string' ? b['email'] : typeof b['domain'] === 'string' ? b['domain'] : '';
      let details = redact(b) as Record<string, unknown>;
      if (how) {
        const answer = (await c.res
          .clone()
          .json()
          .catch(() => ({}))) as Record<string, unknown>;
        const more = await how(answer && typeof answer === 'object' ? answer : {}, b, s.userId);
        if (more.organizations) organizationIds = more.organizations;
        if (more.target !== undefined) {
          target = '';
          named = more.target;
        }
        if (more.details) details = more.details;
      }
      for (const organizationId of organizationIds) {
        await audit(db, { organizationId, teamId, actorId: s.userId, action, target: target || named || where.team || where.org || '', details });
      }
    };
    handler[TAG] = { action };
    return handler;
  };

  /** A route that changes something and records nothing, with the reason. */
  const unaudited = (why: string): MiddlewareHandler<Vars> => {
    const handler: Tagged = (_c, next) => next();
    handler[TAG] = { why };
    return handler;
  };

  return { audited, unaudited };
}

/** What a route's handler declares about the activity log, if anything. */
export function auditTag(handler: unknown): Tag | undefined {
  return typeof handler === 'function' ? (handler as Tagged)[TAG] : undefined;
}
