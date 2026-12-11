import type { Db } from './db.js';
import { log } from './log.js';

/**
 * The audit log: who shared or published what, who changed people,
 * permissions, connections, guides or certifications, and what was asked of
 * the AI with which tools. Organization admins read their organization's log,
 * team leads their team's. Secrets never reach it.
 */

export interface AuditEntry {
  organizationId: string;
  teamId?: string | null | undefined;
  actorId?: string | null | undefined;
  action: string;
  target?: string | undefined;
  details?: Record<string, unknown> | undefined;
}

/** Records an entry. A failure to record never breaks the action it describes. */
export async function audit(db: Db, e: AuditEntry): Promise<void> {
  try {
    await db.query('INSERT INTO audit_log (organization_id, team_id, actor_id, action, target, details) VALUES ($1, $2, $3, $4, $5, $6)', [
      e.organizationId,
      e.teamId ?? null,
      e.actorId ?? null,
      e.action,
      (e.target ?? '').slice(0, 300),
      JSON.stringify(e.details ?? {}),
    ]);
  } catch (err) {
    log.error('audit', 'Could not record an activity', err);
  }
}

/**
 * Records what happened to a person's way in (a sign-in, a wrong password or
 * code) in every organization they belong to, by a team or as its admin: it
 * concerns each of them. Someone in none (an installation admin alone) leaves
 * no entry.
 */
export async function auditPerson(db: Db, userId: string, e: { action: string; details?: Record<string, unknown> }): Promise<void> {
  try {
    const rows = await db.query<{ id: string; email: string }>(
      `SELECT o.id, u.email FROM users u
         JOIN organizations o ON o.id IN (
           SELECT t.organization_id FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = u.id
           UNION SELECT a.organization_id FROM organization_admins a WHERE a.user_id = u.id)
        WHERE u.id = $1`,
      [userId],
    );
    for (const r of rows) await audit(db, { organizationId: r.id, actorId: userId, action: e.action, target: r.email, details: e.details });
  } catch (err) {
    log.error('audit', 'Could not record an activity', err);
  }
}

const SECRET = /pass|secret|token|api_?key|^key$|credential/i;

/** A request body as it may be kept: no secrets, short strings, small lists. */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > 200 ? `${value.slice(0, 200)}…` : value;
  if (typeof value !== 'object' || value === null) return value;
  if (depth > 2) return '…';
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET.test(k)) {
      out[k] = v === null || v === undefined || v === '' ? v : '(hidden)';
      continue;
    }
    // A guide's or a dataset's text is kept elsewhere, not here.
    if (k === 'body' || k === 'sql') {
      out[k] = typeof v === 'string' ? `(${v.length} characters)` : '…';
      continue;
    }
    out[k] = redact(v, depth + 1);
  }
  return out;
}

export interface AuditRow {
  id: number;
  at: string;
  action: string;
  target: string;
  details: Record<string, unknown>;
  actor: { name: string; email: string } | null;
  team: { id: string; name: string } | null;
}

/** The newest entries first; before is an entry id, to page back. */
/**
 * What a reader of the log narrows it to: actions (each exactly, or a family by its prefix with a dot: "member.";
 * several separated by commas), the person who did it (by email), and days (from and to, inclusive, as YYYY-MM-DD
 * in UTC).
 */
export interface AuditFilters {
  action?: string | undefined;
  actor?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A day that exists (2026-02-30 does not): the same day back from a UTC date. */
const isDay = (s: string | undefined): s is string => {
  const at = s && DAY.test(s) ? new Date(`${s}T00:00:00Z`) : null;
  return !!at && !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === s;
};

/** The filters as read from a request's query: anything malformed is left out. */
export function auditFilters(query: (name: string) => string | undefined): AuditFilters {
  const action = query('action')?.trim().slice(0, 400);
  const actor = query('actor')?.trim().toLowerCase().slice(0, 200);
  const from = query('from');
  const to = query('to');
  return {
    ...(action ? { action } : {}),
    ...(actor ? { actor } : {}),
    ...(isDay(from) ? { from } : {}),
    ...(isDay(to) ? { to } : {}),
  };
}

/** The WHERE of a reading of the log, and its parameters. */
function auditWhere(input: { organizationId: string; teamId?: string | undefined } & AuditFilters): { where: string; params: unknown[] } {
  const params: unknown[] = [input.organizationId];
  let where = 'a.organization_id = $1';
  const add = (sql: (n: number) => string, value: unknown) => {
    params.push(value);
    where += ` AND ${sql(params.length)}`;
  };
  if (input.teamId) add((n) => `a.team_id = $${n}`, input.teamId);
  if (input.action) {
    const wanted = input.action
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 20);
    params.push(
      wanted.filter((x) => !x.endsWith('.')),
      wanted.filter((x) => x.endsWith('.')),
    );
    where += ` AND (a.action = ANY($${params.length - 1}::text[]) OR EXISTS (SELECT 1 FROM unnest($${params.length}::text[]) AS f(prefix) WHERE starts_with(a.action, f.prefix)))`;
  }
  if (input.actor) add((n) => `lower(u.email) = $${n}`, input.actor);
  // Days in UTC, whatever the database session's time zone.
  if (input.from) add((n) => `a.created_at >= ($${n}::date)::timestamp AT TIME ZONE 'UTC'`, input.from);
  if (input.to) add((n) => `a.created_at < ($${n}::date + 1)::timestamp AT TIME ZONE 'UTC'`, input.to);
  return { where, params };
}

export async function listAudit(
  db: Db,
  input: { organizationId: string; teamId?: string | undefined; before?: number | undefined; limit?: number | undefined } & AuditFilters,
): Promise<{ entries: AuditRow[]; more: boolean }> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 200);
  const { where: filtered, params } = auditWhere(input);
  let where = filtered;
  if (input.before) {
    params.push(input.before);
    where += ` AND a.id < $${params.length}`;
  }
  params.push(limit + 1);
  const rows = await db.query<AuditDbRow>(
    `SELECT a.id, a.created_at, a.action, a.target, a.details, u.name AS actor_name, u.email AS actor_email,
            t.slug AS team_slug, t.name AS team_name, o.slug AS org_slug
       FROM audit_log a
       JOIN organizations o ON o.id = a.organization_id
       LEFT JOIN users u ON u.id = a.actor_id
       LEFT JOIN teams t ON t.id = a.team_id
      WHERE ${where}
      ORDER BY a.id DESC
      LIMIT $${params.length}`,
    params,
  );
  return { entries: rows.slice(0, limit).map(auditRow), more: rows.length > limit };
}

interface AuditDbRow {
  id: number | string;
  created_at: Date | string;
  action: string;
  target: string;
  details: Record<string, unknown>;
  actor_name: string | null;
  actor_email: string | null;
  team_slug: string | null;
  team_name: string | null;
  org_slug: string;
}

function auditRow(r: AuditDbRow): AuditRow {
  return {
    id: Number(r.id),
    at: new Date(r.created_at).toISOString(),
    action: r.action,
    target: r.target,
    details: r.details ?? {},
    actor: r.actor_name !== null ? { name: r.actor_name, email: r.actor_email ?? '' } : null,
    team: r.team_slug ? { id: `${r.org_slug}/${r.team_slug}`, name: r.team_name ?? r.team_slug } : null,
  };
}

/** Entries of an export at most: past it, the file says there are more (narrow the dates). */
export const AUDIT_EXPORT_MAX = 100_000;
const EXPORT_BATCH = 2_000;

/**
 * The log as it is read for an export, oldest first, a batch at a time (no more than AUDIT_EXPORT_MAX entries):
 * an organization's whole history never sits in memory at once.
 */
export async function* auditBatches(db: Db, input: { organizationId: string; teamId?: string | undefined } & AuditFilters): AsyncGenerator<AuditRow[]> {
  let after = 0;
  let sent = 0;
  while (sent < AUDIT_EXPORT_MAX) {
    const { where, params } = auditWhere(input);
    params.push(after, Math.min(EXPORT_BATCH, AUDIT_EXPORT_MAX - sent));
    const rows = await db.query<AuditDbRow>(
      `SELECT a.id, a.created_at, a.action, a.target, a.details, u.name AS actor_name, u.email AS actor_email,
              t.slug AS team_slug, t.name AS team_name, o.slug AS org_slug
         FROM audit_log a
         JOIN organizations o ON o.id = a.organization_id
         LEFT JOIN users u ON u.id = a.actor_id
         LEFT JOIN teams t ON t.id = a.team_id
        WHERE ${where} AND a.id > $${params.length - 1}
        ORDER BY a.id
        LIMIT $${params.length}`,
      params,
    );
    if (!rows.length) return;
    sent += rows.length;
    after = Number(rows.at(-1)!.id);
    yield rows.map(auditRow);
    if (rows.length < EXPORT_BATCH) return;
  }
}

/** Whether more entries match than an export holds: known before the file starts, so its headers can say so. */
export async function auditExceeds(db: Db, input: { organizationId: string; teamId?: string | undefined } & AuditFilters): Promise<boolean> {
  const { where, params } = auditWhere(input);
  params.push(AUDIT_EXPORT_MAX);
  const rows = await db.query(`SELECT 1 FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE ${where} ORDER BY a.id OFFSET $${params.length} LIMIT 1`, params);
  return rows.length > 0;
}
