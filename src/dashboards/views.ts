import { randomUUID } from 'node:crypto';
import { isUuid } from '../shared/uuid.js';
import type { Db } from '../db.js';
import { UserError } from '../errors.js';
import { isReservedQueryName } from '../shared/template.js';

/**
 * Filters saved under a name on a dashboard: the person's own, one of them
 * opened by default when the address names no filter, and those an editor
 * shared with everyone who sees the dashboard. A view is the address's query
 * (filter values, and the tab); applying it is opening the dashboard there.
 */

/** Views one person keeps on one dashboard. */
export const MAX_VIEWS = 30;
const MAX_QUERY = 4000;
const MAX_PARAMS = 60;

export interface DashboardView {
  id: string;
  name: string;
  query: string;
  mine: boolean;
  shared: boolean;
  is_default: boolean;
  owner: string;
}

/** The filters and the tab of an address, and nothing else of it: what a view keeps. */
export function viewQuery(raw: string): string {
  const out = new URLSearchParams();
  let n = 0;
  for (const [key, value] of new URLSearchParams(raw.replace(/^\?/, ''))) {
    if (key.length > 80 || value.length > 500) continue;
    if (isReservedQueryName(key) && key !== 'tab') continue;
    if (++n > MAX_PARAMS) break;
    out.append(key, value);
  }
  const text = out.toString();
  if (text.length > MAX_QUERY) throw new UserError('These filters are too long to save as a view.', 'invalid', 'view.too_long');
  return text;
}

const cleanName = (name: unknown) => {
  const text = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  if (!text || text.length > 80) throw new UserError('Give the view a name of up to 80 characters.', 'invalid', 'view.name');
  return text;
};

const SHARE_EDITORS = () => new UserError('Only people who edit this dashboard share views of it.', 'forbidden', 'view.share_editors');

export class DashboardViews {
  constructor(
    private readonly db: Db,
    private readonly userId: string,
    /** The dashboard, as the person may see it, and whether they may edit it (share views of it). */
    private readonly dashboard: { id: string; canEdit: boolean },
  ) {}

  /** The person's views, then those others shared, by name. */
  async list(): Promise<DashboardView[]> {
    const rows = await this.db.query<{ id: string; name: string; query: string; user_id: string; shared: boolean; is_default: boolean; owner: string }>(
      `SELECT v.id, v.name, v.query, v.user_id, v.shared, v.is_default, u.name AS owner
         FROM dashboard_views v JOIN users u ON u.id = v.user_id
        WHERE v.dashboard_id = $1 AND (v.user_id = $2 OR v.shared)
        ORDER BY (v.user_id <> $2), lower(v.name)`,
      [this.dashboard.id, this.userId],
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      query: r.query,
      mine: r.user_id === this.userId,
      shared: r.shared,
      // Only one's own view opens by default.
      is_default: r.user_id === this.userId && r.is_default,
      owner: r.owner,
    }));
  }

  /** Saves the filters under a name: a new view, or the person's view of that name again. */
  async save(input: { name: unknown; query: unknown; default?: unknown; shared?: unknown }) {
    const name = cleanName(input.name);
    const query = viewQuery(typeof input.query === 'string' ? input.query : '');
    const shared = input.shared === true;
    if (shared && !this.dashboard.canEdit) throw SHARE_EDITORS();
    const isDefault = input.default === true;
    return this.db.transaction(async (tx) => {
      const [count] = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM dashboard_views WHERE dashboard_id = $1 AND user_id = $2 AND name <> $3', [
        this.dashboard.id,
        this.userId,
        name,
      ]);
      if (count!.n >= MAX_VIEWS) throw new UserError(`You keep ${MAX_VIEWS} views of this dashboard already. Delete one first.`, 'invalid', 'view.too_many', { p1: MAX_VIEWS });
      if (isDefault) await tx.query('UPDATE dashboard_views SET is_default = false WHERE dashboard_id = $1 AND user_id = $2', [this.dashboard.id, this.userId]);
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO dashboard_views (id, dashboard_id, user_id, name, query, is_default, shared) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (dashboard_id, user_id, name) DO UPDATE SET query = EXCLUDED.query, is_default = EXCLUDED.is_default, shared = EXCLUDED.shared, updated_at = now()
         RETURNING id`,
        [randomUUID(), this.dashboard.id, this.userId, name, query, isDefault, shared],
      );
      return { id: row!.id, name, query, is_default: isDefault, shared };
    });
  }

  /** Changes one of the person's views: opened by default or no longer, shared or no longer, another name. */
  async update(id: string, input: { name?: unknown; default?: unknown; shared?: unknown }) {
    await this.#mine(id);
    if (input.shared === true && !this.dashboard.canEdit) throw SHARE_EDITORS();
    const name = input.name === undefined ? undefined : cleanName(input.name);
    if (name !== undefined) {
      const [taken] = await this.db.query<{ id: string }>('SELECT id FROM dashboard_views WHERE dashboard_id = $1 AND user_id = $2 AND name = $3 AND id <> $4', [
        this.dashboard.id,
        this.userId,
        name,
        id,
      ]);
      if (taken) throw new UserError('You have a view of that name already.', 'invalid', 'view.name_taken');
    }
    await this.db.transaction(async (tx) => {
      if (input.default === true) await tx.query('UPDATE dashboard_views SET is_default = false WHERE dashboard_id = $1 AND user_id = $2', [this.dashboard.id, this.userId]);
      const sets: string[] = [];
      const params: unknown[] = [id];
      if (name !== undefined) {
        params.push(name);
        sets.push(`name = $${params.length}`);
      }
      if (typeof input.default === 'boolean') {
        params.push(input.default);
        sets.push(`is_default = $${params.length}`);
      }
      if (typeof input.shared === 'boolean') {
        params.push(input.shared);
        sets.push(`shared = $${params.length}`);
      }
      if (sets.length) await tx.query(`UPDATE dashboard_views SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, params);
    });
    return (await this.list()).find((v) => v.id === id)!;
  }

  async remove(id: string) {
    await this.#mine(id);
    await this.db.query('DELETE FROM dashboard_views WHERE id = $1', [id]);
    return { ok: true as const };
  }

  async #mine(id: string) {
    const rows = isUuid(id)
      ? await this.db.query<{ id: string }>('SELECT id FROM dashboard_views WHERE id = $1 AND dashboard_id = $2 AND user_id = $3', [id, this.dashboard.id, this.userId])
      : [];
    if (!rows[0]) throw new UserError('There is no view of yours with that id on this dashboard.', 'not_found', 'view.not_found');
  }
}
