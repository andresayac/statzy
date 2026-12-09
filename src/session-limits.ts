import type { Db } from './db.js';
import { UserError } from './errors.js';

/**
 * An organization's limits on how long its people stay signed in. A session
 * unused for longer than the organization allows ends; someone in several
 * organizations gets the strictest of them. A personal token of its teams lasts
 * at most so many days, and setting that limit shortens the tokens that would
 * last longer, so the limit holds for every token from then on.
 */

/** Hours a session may go unused when no organization of the person sets fewer: a week. */
export const SESSION_IDLE_HOURS = 168;
/** Hours a session may go unused: an hour, a working day, a day, three days, or a week. */
export const SESSION_IDLE_CHOICES = [1, 8, 24, 72, SESSION_IDLE_HOURS] as const;
/** Days a personal token may last at most; null: as long as its owner chooses, or until revoked. */
export const TOKEN_MAX_CHOICES = [30, 90, 365, null] as const;

export interface SessionLimits {
  idle_hours: number;
  token_max_days: number | null;
}

/**
 * SQL for the hours a person's session may go unused: the fewest any of their
 * organizations sets, or a week. `who` is the SQL that gives their id.
 */
export const idleHoursSql = (who: string) =>
  `(SELECT COALESCE(min(o.session_idle_hours), ${SESSION_IDLE_HOURS}) FROM organizations o
     WHERE o.id IN (SELECT t.organization_id FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = ${who}
                    UNION SELECT a.organization_id FROM organization_admins a WHERE a.user_id = ${who}))`;

export async function sessionLimitsOf(db: Db, organizationId: string): Promise<SessionLimits> {
  const [row] = await db.query<{ idle: number | null; tokens: number | null }>(
    'SELECT session_idle_hours AS idle, token_max_days AS tokens FROM organizations WHERE id = $1',
    [organizationId],
  );
  return { idle_hours: row?.idle ?? SESSION_IDLE_HOURS, token_max_days: row?.tokens ?? null };
}

/**
 * Changes either limit, as given. A token limit shortens the organization's
 * tokens that last longer, or have no end, to end that many days from now.
 */
export async function setSessionLimits(db: Db, organizationId: string, change: Record<string, unknown>): Promise<SessionLimits & { tokens_shortened: number }> {
  const idle = change['idle_hours'];
  const tokens = change['token_max_days'];
  if (idle !== undefined && !(SESSION_IDLE_CHOICES as readonly unknown[]).includes(idle)) {
    throw new UserError(`A session may go unused ${SESSION_IDLE_CHOICES.join(', ')} hours.`, 'invalid', 'org.session_idle', { p1: SESSION_IDLE_CHOICES.join(', ') });
  }
  if (tokens !== undefined && !(TOKEN_MAX_CHOICES as readonly unknown[]).includes(tokens)) {
    const days = TOKEN_MAX_CHOICES.filter((d) => d !== null).join(', ');
    throw new UserError(`Personal tokens may last at most ${days} days, or have no limit (null).`, 'invalid', 'org.token_max', { p1: days });
  }
  let shortened = 0;
  await db.transaction(async (tx) => {
    // A week is the default: kept as none, so a later default applies.
    if (idle !== undefined) await tx.query('UPDATE organizations SET session_idle_hours = $2 WHERE id = $1', [organizationId, idle === SESSION_IDLE_HOURS ? null : idle]);
    if (tokens !== undefined) {
      await tx.query('UPDATE organizations SET token_max_days = $2 WHERE id = $1', [organizationId, tokens]);
      if (tokens !== null) {
        const rows = await tx.query(
          `UPDATE api_tokens SET expires_at = now() + make_interval(days => $2)
            WHERE team_id IN (SELECT id FROM teams WHERE organization_id = $1) AND revoked_at IS NULL
              AND (expires_at IS NULL OR expires_at > now() + make_interval(days => $2))
            RETURNING id`,
          [organizationId, tokens],
        );
        shortened = rows.length;
      }
    }
  });
  return { ...(await sessionLimitsOf(db, organizationId)), tokens_shortened: shortened };
}

/** The most days a personal token of this team may last, or null for no limit. */
export async function tokenMaxDays(db: Db, teamId: string): Promise<number | null> {
  const [row] = await db.query<{ days: number | null }>('SELECT o.token_max_days AS days FROM teams t JOIN organizations o ON o.id = t.organization_id WHERE t.id = $1', [teamId]);
  return row?.days ?? null;
}
