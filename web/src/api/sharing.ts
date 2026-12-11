/** Share links, embeds, pages made outside the platform, and dashboards shared with other teams. */

import { enc, getJson, request, type DataFormat } from './client';
import { type Dashboard, type DashboardData, type FrameComponents, type Visibility } from './dashboards';
import { type DesignSystemInfo } from './design';
import type { TeamShareMode } from '../../../src/shared/api/access';
export type { TeamShareMode } from '../../../src/shared/api/access';

/** A link that opens a published dashboard for someone outside the team. */
export interface ShareLink {
  prefix: string;
  label: string;
  created_by: string | null;
  created_at: string;
  expires_at: string | null;
  password: boolean;
  last_used_at: string | null;
  uses: number;
  /** Stopped: its creator can no longer edit the dashboard, so it does not open until they can again. */
  status: 'active' | 'stopped' | 'expired' | 'revoked';
  /** Sites whose pages may show it in a frame; none: it opens only on its own. */
  embed_sites: string[];
  /** Each view needs a token the site's server signs with the link's secret. */
  signed: boolean;
}

/** A link just created: its addresses and, for a signed one, its secret, shown this once. */
export interface CreatedLink {
  url: string;
  prefix: string;
  expires_at: string | null;
  embed_sites: string[];
  /** The page other sites show in a frame, when it may be embedded. */
  embed_url?: string;
  /** What a site's server signs each view's token with (signed links only). */
  secret?: string;
}

/**
 * A page made outside the platform, as the web app shows it: the address of
 * its first file (which expires), the frame's sandbox, and whether a team lead
 * allowed it to reach other sites and open links. Editors also get what it is
 * made of.
 */
export interface OutsidePage {
  src: string;
  sandbox: string;
  allowed: boolean;
  bundle?: string;
  entry?: string;
  sites?: string[];
  size?: number;
  files?: { path: string; size: number }[];
  allowed_by?: string | null;
  allowed_at?: string | null;
  can_allow?: boolean;
}

/** A page made outside the platform waiting for a lead, in the team's settings. */
export interface PendingPage {
  bundle: string;
  dashboard: string;
  title: string;
  owner: string | null;
  uploaded_at: string;
  entry: string;
  sites: string[];
  size: number;
  files: { path: string; size: number }[];
  /** Where its files are: the folder each file's path goes after. */
  folder: string;
}

/** What uploading a page made outside the platform gave. */
export interface PageSaved {
  name: string;
  title: string;
  status: 'created' | 'updated' | 'unchanged';
  version: number;
  page: { bundle: string; entry: string; files: number; sites: string[]; allowed: boolean };
  skipped: { path: string; reason: 'type' | 'too_large' | 'hidden' | 'path' | 'duplicate' }[];
}

/** A dashboard as a share link shows it: the published version, without the datasets behind it. */
export interface SharedDashboard {
  title: string;
  description: string;
  version: { number: number; saved_at: string };
  team: string;
  doc: Dashboard['doc'];
  frame_html: string;
  /** The images its page shows (pt-image), as data: addresses by their id. */
  assets?: Record<string, string>;
  frame_plugins: string[];
  /** List filters whose choices follow other filters: changing those clears them. */
  filter_deps?: Record<string, string[]>;
  locale: string;
  currency: string;
  /** The design system it is drawn with, as its own team draws it; null: the platform's look. */
  design: DesignSystemInfo | null;
  /** The script of its team's own components (approved versions), by address and hash; null: none. */
  frame_components?: FrameComponents | null;
  /** Filters a signed view's token fixes: not offered to the viewer. */
  fixed?: string[];
  /** A page made outside the platform draws it. */
  page?: OutsidePage | null;
  /** Formats plugins add to download data in, besides CSV. */
  data_formats?: DataFormat[];
}

export const sharing = {
  links: (name: string) => request<{ enabled: boolean; links: ShareLink[]; url_base: string; embed_base: string }>('GET', `/api/dashboards/${enc(name)}/links`),
  create: (name: string, input: { expires_days: number; password?: string; label?: string; embed?: { sites: string[]; signed: boolean } }) =>
    request<CreatedLink>('POST', `/api/dashboards/${enc(name)}/links`, input),
  revoke: (name: string, prefix: string) => request<{ ok: true }>('DELETE', `/api/dashboards/${enc(name)}/links/${enc(prefix)}`),
  open: (token: string, key?: string) => getJson<SharedDashboard>(`/api/shared/${enc(token)}`, key),
  unlock: (token: string, password: string) => request<{ key: string }>('POST', `/api/shared/${enc(token)}/unlock`, { password }),
  data: (token: string, params: URLSearchParams, key?: string, signal?: AbortSignal) =>
    getJson<DashboardData>(`/api/shared/${enc(token)}/data?${params.toString()}`, key, signal),
};

/** A dashboard another team of the organization shares with the team the person works in. */
export interface ReceivedShare {
  id: string;
  title: string;
  /** The team it comes from. */
  team: string;
  mode: TeamShareMode;
  shared_by: string;
  shared_at: string;
}

/** The other teams a dashboard is shared with, for those who may share it. */
export interface DashboardTeams {
  /** Published for the team or an area: it can be shared with other teams. */
  can_share: boolean;
  published: boolean;
  visibility: Visibility;
  /** The other teams of the organization. */
  teams: { ref: string; name: string }[];
  /** working: false while it may not be shared (made private, unpublished, or whoever shared it can no longer share it). */
  shares: { team: string; team_name: string; mode: TeamShareMode; shared_by: string; shared_at: string; working: boolean }[];
}

export const teamSharing = {
  forDashboard: (name: string) => request<DashboardTeams>('GET', `/api/dashboards/${enc(name)}/teams`),
  share: (name: string, team: string, mode: TeamShareMode) => request<DashboardTeams>('POST', `/api/dashboards/${enc(name)}/teams`, { team, mode }),
  unshare: (name: string, team: string) => request<DashboardTeams>('DELETE', `/api/dashboards/${enc(name)}/teams/${team.split('/').map(enc).join('/')}`),
  received: () => request<{ shares: ReceivedShare[] }>('GET', '/api/team-shares'),
  open: (id: string) => getJson<SharedDashboard>(`/api/team-shares/${enc(id)}`),
};
