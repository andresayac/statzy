import type { Db } from './db.js';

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
    console.error('[audit]', err);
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
    console.error('[audit]', err);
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
export async function listAudit(
  db: Db,
  input: { organizationId: string; teamId?: string | undefined; before?: number | undefined; limit?: number | undefined },
): Promise<{ entries: AuditRow[]; more: boolean }> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 200);
  const params: unknown[] = [input.organizationId];
  let where = 'a.organization_id = $1';
  if (input.teamId) {
    params.push(input.teamId);
    where += ` AND a.team_id = $${params.length}`;
  }
  if (input.before) {
    params.push(input.before);
    where += ` AND a.id < $${params.length}`;
  }
  params.push(limit + 1);
  const rows = await db.query<{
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
  }>(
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
  const entries = rows.slice(0, limit).map((r) => ({
    id: Number(r.id),
    at: new Date(r.created_at).toISOString(),
    action: r.action,
    target: r.target,
    details: r.details ?? {},
    actor: r.actor_name !== null ? { name: r.actor_name, email: r.actor_email ?? '' } : null,
    team: r.team_slug ? { id: `${r.org_slug}/${r.team_slug}`, name: r.team_name ?? r.team_slug } : null,
  }));
  return { entries, more: rows.length > limit };
}
