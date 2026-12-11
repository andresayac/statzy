import { useMemo } from 'react';
import { activeTeamId, api, chat, type DashboardSummary } from './api';
import { invalidate, invalidateOn, setQueryData, useQuery, type Query } from './lib/query';

/**
 * The reads several parts of the app share, each under one key: asked once
 * however many show it, and read again when a change through the API touches
 * it (the rules below). The active team is the second part of every key, so a
 * part of the page that stays while the team changes (the menu) reads the new
 * team's; the cache is also cleared then (App.tsx).
 */

// An organization's or a team's assistant settings change it (turning it on, its models, a budget).
invalidateOn(/^\/api\/admin\/orgs\/[^/]+(\/teams\/[^/]+)?\/ai(\/|$)/, ['chatStatus']);

// What adds, removes, renames, moves or publishes a dashboard (the sample data makes one too): the lists read again.
// Editing a draft does not, nor do comments, views or deliveries; a star changes the lists in place (markFavourite).
// The assistant's edits come from its answers (api/chat.ts).
invalidateOn(
  /^\/api\/pages$|^\/api\/files\/sample$|^\/api\/dashboards\/[^/]+(\/(duplicate|area|archive|restore|template|publish|revert|access))?$|^\/api\/chat\/[^/]+\/(pin|undo|actions\/[^/]+)$/,
  ['dashboards'],
);

/** Whether the assistant is on for the person, and what the team spent of its budget. */
export function useChatStatus() {
  return useQuery(['chatStatus', activeTeamId()], () => chat.status(), { staleMs: 60_000 });
}

export type DashboardScope = 'mine' | 'team' | 'shared' | 'favourites' | 'archived' | 'all';

/** The dashboards of one scope of the active team; null waits (nothing asks for them yet). */
export function useDashboards(scope: DashboardScope | null): Query<DashboardSummary[]> {
  return useQuery(scope ? ['dashboards', activeTeamId(), scope] : null, () => api.dashboards(scope ?? 'all', '').then((r) => r.dashboards));
}

/** Marks a dashboard a favourite (or not) in every list at once, without reading them again; the list of favourites is. */
export function markFavourite(name: string, on: boolean) {
  for (const scope of ['mine', 'team', 'shared', 'archived', 'all'] as const)
    setQueryData<DashboardSummary[] | undefined>(['dashboards', activeTeamId(), scope], (list) => list?.map((d) => (d.name === name ? { ...d, favourite: on } : d)));
  invalidate(['dashboards', activeTeamId(), 'favourites']);
}

/** Every dashboard the person can open in the active team: theirs, the team's and those shared with them. Off: no team yet. */
export function useLibrary(on = true): { data: DashboardSummary[] | undefined; error: string } {
  const mine = useDashboards(on ? 'mine' : null);
  const team = useDashboards(on ? 'team' : null);
  const shared = useDashboards(on ? 'shared' : null);
  const data = useMemo(() => {
    if (!mine.data || !team.data || !shared.data) return undefined;
    const all = new Map<string, DashboardSummary>();
    for (const d of [...mine.data, ...team.data, ...shared.data]) all.set(d.name, d);
    return [...all.values()];
  }, [mine.data, team.data, shared.data]);
  return { data, error: mine.error || team.error || shared.error };
}
