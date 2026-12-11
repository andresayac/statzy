import { deleteInBatches, type Db } from './db.js';
import { UserError } from './errors.js';

/**
 * How long an organization keeps what its people asked and did: the
 * conversations with the assistant (their messages, evidence, attached files
 * and ratings go with them), the query log, and the activity log. An
 * organization admin chooses; the hourly housekeeping deletes what is older.
 * Spending on the assistant is kept: it is counted apart, without what was asked.
 */

/** The lengths an admin may choose, in days; null keeps them as long as the organization exists. */
export { RETENTION_CHOICES } from './shared/limits.js';
import { RETENTION_CHOICES } from './shared/limits.js';
import type { Retention } from './shared/api/access.js';
export type { Retention } from './shared/api/access.js';

export type RetentionKind = keyof typeof RETENTION_CHOICES;

const COLUMNS: Record<RetentionKind, string> = {
  conversations: 'keep_conversations_days',
  query_log: 'keep_query_log_days',
  activity: 'keep_activity_days',
};

export async function retentionOf(db: Db, organizationId: string): Promise<Retention> {
  const [row] = await db.query<{ conversations: number | null; query_log: number; activity: number | null }>(
    `SELECT keep_conversations_days AS conversations, keep_query_log_days AS query_log, keep_activity_days AS activity
       FROM organizations WHERE id = $1`,
    [organizationId],
  );
  return row ?? { conversations: null, query_log: 90, activity: null };
}

/** Sets the lengths given (the others stay), each one of its choices. */
export async function setRetention(db: Db, organizationId: string, input: Record<string, unknown>): Promise<Retention> {
  const sets: string[] = [];
  const values: unknown[] = [organizationId];
  for (const kind of Object.keys(RETENTION_CHOICES) as RetentionKind[]) {
    if (!Object.hasOwn(input, kind)) continue;
    const value = input[kind];
    const choices = RETENTION_CHOICES[kind] as readonly (number | null)[];
    if (!choices.includes(value as number | null)) {
      const list = choices.map((c) => (c === null ? 'null' : String(c))).join(', ');
      throw new UserError(`${kind} must be one of ${list} (days; null keeps them).`, 'invalid', 'org.bad_retention', { p1: kind, p2: list });
    }
    values.push(value);
    sets.push(`${COLUMNS[kind]} = $${values.length}`);
  }
  if (sets.length) await db.query(`UPDATE organizations SET ${sets.join(', ')} WHERE id = $1`, values);
  return retentionOf(db, organizationId);
}

/**
 * Deletes what each organization keeps no longer: conversations idle for
 * longer than it keeps them (never one the assistant is answering, nor a
 * reference question of its team: a lead takes it off first), queries
 * logged and activity recorded before then.
 */
export async function sweepRetention(db: Db): Promise<Record<RetentionStep, number>> {
  const out = {} as Record<RetentionStep, number>;
  for (const [step, run] of Object.entries(retentionSteps(db)) as [RetentionStep, () => Promise<number>][]) out[step] = await run();
  return out;
}

export type RetentionStep = 'conversations' | 'query_log' | 'app_calls' | 'audit_log' | 'notifications' | 'dashboard_opens';

/** Each deletion of sweepRetention on its own, so the housekeeping can go on past one that fails. */
export function retentionSteps(db: Db): Record<RetentionStep, () => Promise<number>> {
  // In batches: the first sweep after an organization shortens how long it keeps something deletes its whole backlog.
  return {
    conversations: () => deleteInBatches(
      db,
      'conversations',
      `SELECT c.ctid FROM conversations c JOIN teams t ON t.id = c.team_id JOIN organizations o ON o.id = t.organization_id
        WHERE o.keep_conversations_days IS NOT NULL
          AND c.updated_at < now() - make_interval(days => o.keep_conversations_days)
          AND c.reference_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM running_turns r WHERE r.conversation_id = c.id)`,
    ),
    query_log: () => deleteInBatches(
      db,
      'query_log',
      `SELECT q.ctid FROM query_log q JOIN teams t ON t.id = q.team_id JOIN organizations o ON o.id = t.organization_id
        WHERE q.created_at < now() - make_interval(days => o.keep_query_log_days)`,
    ),
    // Calls to the applications' tools are kept as long as the queries.
    app_calls: () => deleteInBatches(
      db,
      'app_calls',
      `SELECT a.ctid FROM app_calls a JOIN teams t ON t.id = a.team_id JOIN organizations o ON o.id = t.organization_id
        WHERE a.created_at < now() - make_interval(days => o.keep_query_log_days)`,
    ),
    audit_log: () => deleteInBatches(
      db,
      'audit_log',
      `SELECT a.ctid FROM audit_log a JOIN organizations o ON o.id = a.organization_id
        WHERE o.keep_activity_days IS NOT NULL
          AND a.created_at < now() - make_interval(days => o.keep_activity_days)
          -- What the organization's receiver has not taken yet stays until it does (audit-sink.ts).
          AND NOT EXISTS (SELECT 1 FROM organization_audit_sinks s WHERE s.organization_id = a.organization_id AND a.id > s.last_sent_id)`,
    ),
    // The bell keeps 90 days, read or not.
    notifications: () => deleteInBatches(db, 'notifications', `SELECT ctid FROM notifications WHERE created_at < now() - interval '90 days'`),
    // Who read what goes with the activity log.
    dashboard_opens: () => deleteInBatches(
      db,
      'dashboard_opens',
      `SELECT v.ctid FROM dashboard_opens v JOIN dashboards d ON d.id = v.dashboard_id JOIN teams t ON t.id = d.team_id JOIN organizations o ON o.id = t.organization_id
        WHERE o.keep_activity_days IS NOT NULL AND v.day < current_date - o.keep_activity_days`,
    ),
  };
}
