import { randomUUID } from 'node:crypto';
import type { Db } from './db.js';

/**
 * What the app tells a person in its bell, besides any email: a mention or a
 * reply in a comment, a dashboard shared with them, a component waiting for
 * their review, a schedule of theirs that stopped or keeps failing, a dataset
 * of theirs whose data arrives late. Each kind can be turned off. The subject
 * carries what the bell writes (names, not sentences: the web app words them in
 * the person's language) and where it leads.
 */

import { NOTIFICATION_KINDS, type NotificationItem, type NotificationKind, type NotificationSubject } from './shared/api/notifications.js';

export { NOTIFICATION_KINDS, type NotificationKind, type NotificationSubject };

/**
 * Tells people something in the bell, in a team: each once, unless they turned that kind off. The ones who did
 * something themselves are never told about it (pass them as by).
 */
export async function notify(db: Db, input: { userIds: readonly string[]; teamId: string; kind: NotificationKind; subject: NotificationSubject; by?: string | undefined }): Promise<number> {
  const wanted = [...new Set(input.userIds)].filter((id) => id && id !== input.by);
  if (!wanted.length) return 0;
  const off = await db.query<{ user_id: string }>('SELECT user_id FROM notification_prefs WHERE user_id = ANY($1::uuid[]) AND kind = $2 AND NOT in_app', [wanted, input.kind]);
  const muted = new Set(off.map((r) => r.user_id));
  let told = 0;
  for (const userId of wanted) {
    if (muted.has(userId)) continue;
    await db.query('INSERT INTO notifications (id, user_id, team_id, kind, subject) VALUES ($1, $2, $3, $4, $5)', [randomUUID(), userId, input.teamId, input.kind, JSON.stringify(input.subject)]);
    told += 1;
  }
  return told;
}

/** The same, for people named by their email (the members of the team only). */
export async function notifyByEmail(db: Db, input: { emails: readonly string[]; teamId: string; kind: NotificationKind; subject: NotificationSubject; by?: string | undefined }): Promise<number> {
  if (!input.emails.length) return 0;
  const rows = await db.query<{ id: string }>(
    'SELECT u.id FROM users u JOIN team_members m ON m.user_id = u.id AND m.team_id = $2 WHERE lower(u.email) = ANY($1::text[])',
    [input.emails.map((e) => e.toLowerCase()), input.teamId],
  );
  return notify(db, { userIds: rows.map((r) => r.id), teamId: input.teamId, kind: input.kind, subject: input.subject, by: input.by });
}

/** A team's leads, to tell what waits for them. */
export async function teamLeads(db: Db, teamId: string): Promise<string[]> {
  return (await db.query<{ user_id: string }>("SELECT user_id FROM team_members WHERE team_id = $1 AND role = 'lead'", [teamId])).map((r) => r.user_id);
}

/** A person's latest notifications, of every team they are in, and how many they have not read. */
export async function listNotifications(db: Db, userId: string, limit = 50): Promise<{ items: NotificationItem[]; unread: number }> {
  const rows = await db.query<{ id: string; kind: NotificationKind; subject: NotificationSubject; created_at: Date | string; read_at: Date | string | null; team: string }>(
    `SELECT n.id, n.kind, n.subject, n.created_at, n.read_at, o.slug || '/' || t.slug AS team
       FROM notifications n JOIN teams t ON t.id = n.team_id JOIN organizations o ON o.id = t.organization_id
      WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT $2`,
    [userId, Math.min(Math.max(limit, 1), 100)],
  );
  return {
    items: rows.map((r) => ({ id: r.id, kind: r.kind, subject: r.subject, created_at: new Date(r.created_at).toISOString(), read: r.read_at !== null, team: r.team })),
    unread: await unreadCount(db, userId),
  };
}

export async function unreadCount(db: Db, userId: string): Promise<number> {
  const [row] = await db.query<{ n: string | number }>('SELECT count(*) AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [userId]);
  return Number(row?.n ?? 0);
}

/** Marks some of a person's notifications read, or all of them. */
export async function markRead(db: Db, userId: string, ids: readonly string[] | 'all'): Promise<number> {
  const rows =
    ids === 'all'
      ? await db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL RETURNING id', [userId])
      : await db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND id = ANY($2::uuid[]) RETURNING id', [
          userId,
          ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id)),
        ]);
  return rows.length;
}

/** Which kinds a person sees: all of them unless turned off. */
export async function notificationPrefs(db: Db, userId: string): Promise<{ kind: NotificationKind; in_app: boolean }[]> {
  const off = new Set((await db.query<{ kind: string }>('SELECT kind FROM notification_prefs WHERE user_id = $1 AND NOT in_app', [userId])).map((r) => r.kind));
  return NOTIFICATION_KINDS.map((kind) => ({ kind, in_app: !off.has(kind) }));
}

export async function setNotificationPref(db: Db, userId: string, kind: NotificationKind, inApp: boolean): Promise<void> {
  await db.query(
    `INSERT INTO notification_prefs (user_id, kind, in_app) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, kind) DO UPDATE SET in_app = EXCLUDED.in_app`,
    [userId, kind, inApp],
  );
}
