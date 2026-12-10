import type { Db } from './db.js';

/**
 * Visits to dashboards, recorded where they happen (opening one in the app, a share link): kept apart from
 * readership.ts, which reads them, so what records a visit pulls in nothing else.
 */

/** A visit: a member's id, or a share link's ('link:' and its id). Reloads within half an hour count once. */
export async function recordOpen(db: Db, dashboardId: string, reader: string): Promise<void> {
  await db.query(
    `INSERT INTO dashboard_opens (dashboard_id, day, reader) VALUES ($1, current_date, $2)
     ON CONFLICT (dashboard_id, day, reader) DO UPDATE SET
       opens = dashboard_opens.opens + CASE WHEN dashboard_opens.last_at < now() - interval '30 minutes' THEN 1 ELSE 0 END,
       last_at = now()`,
    [dashboardId, reader],
  );
}
