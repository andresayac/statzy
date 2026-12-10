/**
 * The HTTP API's contract (see access.ts): who reads what, for a team's leads (GET /api/admin/teams/:org/:team/usage)
 * and for those who may change a dashboard (GET /api/dashboards/:name/usage).
 */

export interface DashboardReadership {
  name: string;
  title: string;
  owner: string | null;
  published: boolean;
  archived: boolean;
  created_at: string;
  updated_at: string;
  /** Visits by members, and how many members, in the period. */
  opens: number;
  readers: number;
  /** Visits through share links. */
  link_opens: number;
  last_opened_at: string | null;
  /** Deliveries and alerts that go out (not paused). */
  deliveries: number;
  /** The members who read it, when the organization shows names. */
  reader_names?: string[];
}

export interface Readership {
  days: number;
  /** Whether readers' names are shown. */
  names: boolean;
  dashboards: DashboardReadership[];
  /** Datasets no dashboard of the team reads. */
  unread_datasets: { name: string; description: string }[];
  /** Members who have not signed in during the period (signed_in_at null: not since it is recorded). */
  absent_members: { email: string; name: string; role: string; signed_in_at: string | null }[];
}

/** One dashboard's visits in the period: counts only. */
export interface DashboardVisits {
  days: number;
  opens: number;
  readers: number;
  link_opens: number;
}
