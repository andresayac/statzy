import { datasetsRead } from './catalog.js';
import type { Db } from './db.js';
import type { DashboardVisits, Readership } from './shared/api/readership.js';
export type { DashboardReadership, DashboardVisits, Readership } from './shared/api/readership.js';
export { recordOpen } from './dashboard-opens.js';

/**
 * Who reads what (FEAT-11): a visit to a dashboard, counted once in half an hour per reader and day, from the app
 * and from share links; and, for a team's leads, which dashboards are read, by how many, and which nobody opens,
 * which datasets no dashboard reads, and which members are no longer active (in the app or with a personal
 * token). Readers' names only when the
 * organization says so: counts otherwise. The rows go with the activity log's retention (retention.ts).
 */

/** Periods a lead looks at, in days. */
export const READERSHIP_DAYS = [30, 90] as const;


const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());

/** Whether an organization shows readers' names to its teams' leads. */
export async function readerNames(db: Db, organizationId: string): Promise<boolean> {
  const [row] = await db.query<{ on: boolean }>('SELECT usage_names AS on FROM organizations WHERE id = $1', [organizationId]);
  return row?.on ?? false;
}

/** A team's usage over the last days, for its leads. */
export async function readership(db: Db, team: { id: string; organizationId: string }, days: number): Promise<Readership> {
  const names = await readerNames(db, team.organizationId);
  const rows = await db.query<{
    id: string;
    name: string;
    title: string;
    owner: string | null;
    published: boolean;
    archived: boolean;
    created_at: Date;
    updated_at: Date;
    opens: number | string;
    readers: number | string;
    link_opens: number | string;
    last_opened_at: Date | null;
    deliveries: number | string;
  }>(
    `SELECT d.id, d.slug AS name, d.title, u.name AS owner, d.published_version IS NOT NULL AS published,
            d.archived_at IS NOT NULL AS archived, d.created_at, d.updated_at,
            coalesce(sum(o.opens) FILTER (WHERE o.reader NOT LIKE 'link:%'), 0) AS opens,
            count(DISTINCT o.reader) FILTER (WHERE o.reader NOT LIKE 'link:%') AS readers,
            coalesce(sum(o.opens) FILTER (WHERE o.reader LIKE 'link:%'), 0) AS link_opens,
            max(o.last_at) AS last_opened_at,
            (SELECT count(*) FROM dashboard_schedules s WHERE s.dashboard_id = d.id AND NOT s.paused) AS deliveries
       FROM dashboards d
       LEFT JOIN users u ON u.id = d.owner_id
       LEFT JOIN dashboard_opens o ON o.dashboard_id = d.id AND o.day > current_date - $2::int
      WHERE d.team_id = $1
      GROUP BY d.id, u.name
      ORDER BY d.title`,
    [team.id, days],
  );
  const readersOf = new Map<string, string[]>();
  if (names && rows.length) {
    const named = await db.query<{ dashboard_id: string; name: string }>(
      `SELECT DISTINCT o.dashboard_id, u.name
         FROM dashboard_opens o JOIN users u ON u.id::text = o.reader
        WHERE o.dashboard_id = ANY($1::uuid[]) AND o.day > current_date - $2::int
        ORDER BY u.name`,
      [rows.map((r) => r.id), days],
    );
    for (const r of named) readersOf.set(r.dashboard_id, [...(readersOf.get(r.dashboard_id) ?? []), r.name]);
  }
  const read = await datasetsRead(db, team.id);
  const datasets = await db.query<{ name: string; description: string }>('SELECT name, description FROM datasets WHERE team_id = $1 ORDER BY name', [team.id]);
  // Active: signed in to the app, or used a personal token of the team (Claude over MCP, a script).
  const absent = await db.query<{ email: string; name: string; role: string; signed_in_at: Date | null }>(
    `SELECT email, name, role, seen AS signed_in_at FROM (
       SELECT u.email, u.name, m.role,
              greatest(u.signed_in_at, (SELECT max(t.last_used_at) FROM api_tokens t WHERE t.user_id = u.id AND t.team_id = m.team_id)) AS seen
         FROM team_members m JOIN users u ON u.id = m.user_id
        WHERE m.team_id = $1) x
      WHERE seen IS NULL OR seen < now() - make_interval(days => $2::int)
      ORDER BY seen NULLS FIRST, name`,
    [team.id, days],
  );
  return {
    days,
    names,
    dashboards: rows.map((r) => ({
      name: r.name,
      title: r.title,
      owner: r.owner,
      published: r.published,
      archived: r.archived,
      created_at: iso(r.created_at)!,
      updated_at: iso(r.updated_at)!,
      opens: Number(r.opens),
      readers: Number(r.readers),
      link_opens: Number(r.link_opens),
      last_opened_at: iso(r.last_opened_at),
      deliveries: Number(r.deliveries),
      ...(names ? { reader_names: readersOf.get(r.id) ?? [] } : {}),
    })),
    unread_datasets: datasets.filter((d) => !read.has(d.name)),
    absent_members: absent.map((m) => ({ email: m.email, name: m.name, role: m.role, signed_in_at: iso(m.signed_in_at) })),
  };
}

/** One dashboard's visits in the period: counts, for whoever sees it. */
export async function dashboardReadership(db: Db, dashboardId: string, days: number): Promise<DashboardVisits> {
  const [r] = await db.query<{ opens: number | string; readers: number | string; link_opens: number | string }>(
    `SELECT coalesce(sum(opens) FILTER (WHERE reader NOT LIKE 'link:%'), 0) AS opens,
            count(DISTINCT reader) FILTER (WHERE reader NOT LIKE 'link:%') AS readers,
            coalesce(sum(opens) FILTER (WHERE reader LIKE 'link:%'), 0) AS link_opens
       FROM dashboard_opens WHERE dashboard_id = $1 AND day > current_date - $2::int`,
    [dashboardId, days],
  );
  return { days, opens: Number(r?.opens ?? 0), readers: Number(r?.readers ?? 0), link_opens: Number(r?.link_opens ?? 0) };
}
