import { findTeam, type Role, type TeamRef } from '../../../admin.js';
import { canManageOrganization, canManageTeam, findOrganization, isInstallationAdmin } from '../../../access.js';
import { checkApiKey, type ModelCall } from '../../../ai/agent.js';
import { checkOpenAiKey } from '../../../ai/providers/openai-compatible.js';
import type { McpServices } from '../../../mcp.js';
import { UserError } from '../../../errors.js';
import { Limiter } from '../../../limiter.js';
import { chosenLanguages, invitationMail, trySend, type Mailer } from '../../../mail.js';
import type { Session } from '../../../sessions.js';
import { sessionOf, type Ctx } from '../../kit.js';
import { INVITATIONS_PER_HOUR } from '../../../shared/limits.js';
import { auditing } from './audit.js';

export interface AdminApiOptions {
  publicUrl: string;
  /** Language of the installation's emails. */
  locale: string;
  mailer?: Mailer | undefined;
  /** Checks an API key before it is stored. Tests replace it. */
  checkAiKey?: typeof checkApiKey | undefined;
  /** Checks an OpenAI-compatible address and key; tests pass their own. */
  checkOpenAiKey?: typeof checkOpenAiKey | undefined;
  /** The model client; tests (and the end-to-end suite) pass their own. */
  model?: ((apiKey: string) => ModelCall) | undefined;
}

export const NOT_FOUND = 'Not found, or you cannot manage it.';

/** Invitations one person may make or renew in an hour: enough to bring a whole team in, not to send the platform's email to anyone at will. */
export const INVITATIONS = new Limiter('invitations', INVITATIONS_PER_HOUR, 3_600_000);

export function list(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean);
}

export function int(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new UserError(`${name} must be a whole number from ${min} to ${max}.`, 'invalid', 'number.range', { p1: name, p2: min, p3: max });
  return n;
}

/** A setting that is on or off: true or false, nothing else. A typo or "true" would otherwise turn it off. */
export function flag(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new UserError(`${name} must be true or false.`, 'invalid', 'setting.boolean', { p1: name });
  return value;
}

/** What the administration's route files share: who may manage what, and invitations. */
export function adminContext(services: McpServices, options: AdminApiOptions) {
  const db = services.db;
  const pool = services.pool;
  const { audited, unaudited } = auditing(db);
  /** Runs a handler with the caller's session; what it throws is answered by the app's error handler. */
  const guarded = (handler: (c: Ctx, s: Session) => Promise<Response>) => (c: Ctx) => handler(c, sessionOf(c));

  const managedTeam = async (c: Ctx, userId: string): Promise<TeamRef> => {
    const ref = `${c.req.param('org')}/${c.req.param('team')}`;
    let team: TeamRef;
    try {
      team = await findTeam(db, ref);
    } catch {
      throw new UserError(NOT_FOUND, 'not_found', 'admin.not_found');
    }
    if (!(await canManageTeam(db, userId, team.id))) throw new UserError(NOT_FOUND, 'not_found', 'admin.not_found');
    return team;
  };

  const managedOrganization = async (c: Ctx, userId: string) => {
    let org: { id: string; slug: string; name: string };
    try {
      org = await findOrganization(db, c.req.param('org') ?? '');
    } catch {
      throw new UserError(NOT_FOUND, 'not_found', 'admin.not_found');
    }
    if (!(await canManageOrganization(db, userId, org.id))) throw new UserError(NOT_FOUND, 'not_found', 'admin.not_found');
    return org;
  };

  const needInstallationAdmin = async (userId: string) => {
    if (!(await isInstallationAdmin(db, userId))) throw new UserError(NOT_FOUND, 'not_found', 'admin.not_found');
  };

  const teamRef = (t: TeamRef) => `${t.organizationSlug}/${t.slug}`;

  /** Each invitation made or renewed counts against its inviter's brake: invitations go out as the platform's email, with the inviter's name in them. */
  const inviting = async (userId: string) => {
    if (!(await INVITATIONS.take(db, userId))) {
      throw new UserError(`You sent ${INVITATIONS.max} invitations in the last hour. Wait a while before sending more.`, 'forbidden', 'invite.too_many', { p1: INVITATIONS.max });
    }
  };

  const inviteUrl = (token: string) => `${options.publicUrl}/invite/${token}`;

  /** Sends the invitation by email when possible; otherwise the inviter gets the link to pass on. */
  const deliver = async (
    inv: { token: string; email: string; expiresAt: Date },
    invitedBy: string,
    target: { kind: 'team'; team: TeamRef; role: Role } | { kind: 'organization'; organization: string },
  ) => {
    const url = inviteUrl(inv.token);
    const organization =
      target.kind === 'organization'
        ? target.organization
        : ((await db.query<{ name: string }>('SELECT name FROM organizations WHERE id = $1', [target.team.organizationId]))[0]?.name ?? '');
    const mail = invitationMail(
      {
        to: inv.email,
        url,
        invitedBy,
        kind: target.kind,
        organization,
        ...(target.kind === 'team' ? { team: target.team.name, role: target.role } : {}),
        expiresAt: inv.expiresAt,
      },
      { locale: options.locale, timeZone: services.timeZone, language: (await chosenLanguages(db, [inv.email])).get(inv.email.toLowerCase()) },
    );
    const sent = await trySend(options.mailer, mail);
    return { email: inv.email, sent, ...(sent ? {} : { url }), expires_at: inv.expiresAt.toISOString() };
  };

  return { services, options, db, pool, guarded, audited, unaudited, managedTeam, managedOrganization, needInstallationAdmin, teamRef, inviting, deliver };
}

export type AdminContext = ReturnType<typeof adminContext>;
