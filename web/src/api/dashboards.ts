/** Dashboards: the library, a dashboard, its data and its versions; and the calls of the web app's pages (api). */
import type { TeamEvent } from '../../../src/shared/api/events';
import type { AttributeSyntax } from '../../../src/shared/attribute-syntax';
import type { Look } from '../../../src/shared/template';

import type { Language } from '../i18n';
import { t } from '../i18n';
import { type Me, type MyAppAccount, type SecondStep } from './account';
import { type Role } from './admin';
import { type BlockChanges } from './chat';
import { enc, request } from './client';
import { type CommentInput, type CommentPerson, type CommentThread } from './comments';
import { type DesignChoices, type DesignSystemInfo } from './design';
import { type AlertCheck, type AlertCondition, type DashboardSchedules, type Frequency, type PersonalDeliveries, type Schedule, type ScheduleInput } from './schedules';
import { type OutsidePage, type PageSaved } from './sharing';
import type { Visibility } from '../../../src/shared/api/access';
import type { Metric } from '../../../src/shared/api/metrics';
import type { AssetInfo, SourceData, LayoutBlock, TouchEdit } from '../../../src/shared/api/dashboards';
export type { AssetInfo, SourceData, LayoutBlock, TouchEdit } from '../../../src/shared/api/dashboards';
import type { NotificationItem, NotificationKind, NotificationPref } from '../../../src/shared/api/notifications';
export type { NotificationItem, NotificationKind, NotificationPref } from '../../../src/shared/api/notifications';
export type { Visibility } from '../../../src/shared/api/access';
import type { DashboardVisits } from '../../../src/shared/api/readership';
export type { DashboardVisits } from '../../../src/shared/api/readership';

/** A team's own component in the team's settings: its approved version and any waiting for review. */
export interface OwnComponentSummary {
  tag: string;
  title: string;
  description: string;
  approved: { version: number; by: string | null; at: string | null } | null;
  pending: { version: number; by: string | null; at: string } | null;
  rejected: { version: number; note: string | null } | null;
}

export interface OwnComponentAttribute {
  type: string;
  description: string;
  required?: boolean;
  values?: string[];
  of?: string;
}

/** One version of a team's component, for its review. */
export interface OwnComponentVersion {
  version: number;
  status: 'pending' | 'approved' | 'rejected' | 'replaced';
  spec: {
    title: string;
    description: string;
    attributes: Record<string, OwnComponentAttribute>;
    example: string;
    sample: Record<string, { columns: { name: string; type: string }[]; rows: unknown[][] }>;
  };
  code: string;
  proposed_by: string | null;
  proposed_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  /** Its script alone, to draw its example: by address and hash. */
  frame: FrameComponents | null;
}

/** Where the frame gets the team's own components, and the hash its policy allows. */
export interface FrameComponents {
  src: string;
  sha256: string;
}

/** Who a dashboard's published version is for, in a word or two: "Only me", "Area Sales", "Team". */
export function audienceLabel(d: { visibility: Visibility; area: { name: string } | null }): string {
  if (d.visibility === 'area') return t('home.card.area', { area: d.area?.name ?? '' });
  return t(d.visibility === 'team' ? 'home.card.team' : 'home.card.private');
}

export interface DashboardSummary {
  name: string;
  title: string;
  owner: string;
  mine: boolean;
  visibility: Visibility;
  /** Who edits it: whoever the role and visibility allow, or only the people listed (and the team's leads). */
  edit_policy: 'role' | 'listed';
  /** Its owner or a team lead: can change who sees and edits it. */
  can_share: boolean;
  area: { id: string; name: string } | null;
  published: boolean;
  unpublished_changes: boolean;
  can_edit: boolean;
  /** Can archive and restore it: whoever can edit it, or a team lead when its owner left the team. */
  can_manage: boolean;
  /** Its owner, or a team lead for a team dashboard: can delete it once archived. */
  can_delete: boolean;
  draft_version: number;
  published_version: number | null;
  updated_at: string;
  archived: boolean;
  archived_at: string | null;
  archived_by: string | null;
  /** Offered as a template of the team: what it is good for, who offered it and when. */
  template: { note: string; by: string | null; at: string } | null;
  /** Among the person's favourites; when they last opened it (null: never). */
  favourite: boolean;
  opened_at: string | null;
}

/** A dashboard of the team offered as a template. */
export interface TeamTemplate {
  name: string;
  title: string;
  description: string | null;
  note: string;
  by: string | null;
  at: string;
  area: { id: string; name: string } | null;
  layout: LayoutBlock[];
}

/** A template another team of the organization shares with this one. */
export interface SharedTemplate {
  id: string;
  title: string;
  team: string;
  shared_by: string | null;
  shared_at: string;
  description: string | null;
  layout: LayoutBlock[];
}

/** Who sees and edits a dashboard: for its owner and the team's leads. */
export interface DashboardAccess {
  name: string;
  visibility: Visibility;
  edit_policy: 'role' | 'listed';
  area: { id: string; name: string } | null;
  owner: string;
  /** Every member of the team, with what they were granted and what they can do with it. */
  members: { email: string; name: string; role: Role; owner: boolean; in_area: boolean; grant: 'view' | 'edit' | null; sees: boolean; edits: boolean }[];
}

/** A dashboard's versions, newest first, and what each changed. */
export interface DashboardVersions {
  draft: number;
  published: number | null;
  /** Older versions are left: ask with before. */
  more?: boolean;
  versions: { number: number; author: string | null; source: 'web' | 'ai' | 'mcp' | 'import'; saved_at: string; changes: BlockChanges }[];
}

export type DashboardFilter =
  | { name: string; type: 'date_range'; label?: string; default?: string; tabs?: string[] }
  | { name: string; type: 'list'; label?: string; tabs?: string[]; options: { data: string; column: string; count?: string }; multiple?: boolean; default?: string[] }
  | { name: string; type: 'search'; label?: string; placeholder?: string; tabs?: string[] }
  | { name: string; type: 'number_range'; label?: string; min?: number; max?: number; step?: number; unit?: string; tabs?: string[] }
  | { name: string; type: 'parameter'; label?: string; default: number; min?: number; max?: number; step?: number; unit?: string; tabs?: string[] };

export type FilterValues = Record<string, string | string[]>;

export interface Dashboard extends DashboardSummary {
  /** history: an earlier version, shown to editors. */
  version: { kind: 'draft' | 'published' | 'history'; number: number; author: string | null; saved_at: string };
  can_publish_team: boolean;
  /** It has an area and this person may publish it for that area. */
  can_publish_area: boolean;
  can_publish_private: boolean;
  doc: {
    title: string;
    description?: string;
    filters?: DashboardFilter[];
    tabs?: { id: string; label: string }[];
    data?: Record<string, { dataset: string; label?: string }>;
    drill?: Record<string, { dataset: string; label?: string; inputs: string[] }>;
    /** Tables of the team's files people may change from the page. */
    edits?: Record<string, { table: string; key: string[]; columns: string[]; label?: string }>;
    look?: Look;
    /** What the assistant assumed, for an editor to check before publishing. */
    assumptions?: string[];
    html: string;
    /** A page made outside the platform draws it instead of html blocks. */
    page?: { bundle: string };
  };
  /** A page made outside the platform: where its files are, and (editors) what they are. */
  page?: OutsidePage | null;
  /** The page as the frame draws it: every element numbered, so a selection can name it. */
  frame_html: string;
  /** The images its page shows (pt-image), as data: addresses by their id. */
  assets?: Record<string, string>;
  frame_plugins: string[];
  /** Whether the person may change the data the page lets people change (its "edits"): any member but a viewer. */
  can_change_data?: boolean;
  /** List filters whose choices follow other filters: changing those clears them. */
  filter_deps?: Record<string, string[]>;
  locale: string;
  /** Currency of the page's money figures: its own, the team's or the installation's. */
  currency: string;
  /** The design system it is drawn with: the one its look names, else the team's; null: the platform's look. */
  design: DesignSystemInfo | null;
  /** The script of the team's own components as this version draws them; null: none. */
  frame_components?: FrameComponents | null;
  /** Threads of comments on its blocks still open. */
  open_comments?: number;
}

/** What the person clicked in the drawn dashboard, as the frame reports it. */
export interface FrameSelection {
  /** Number of the element in the page. */
  node: number;
  block: string;
  tag: string;
  /** What it shows on screen. */
  text: string;
  /** The loop rows it was drawn with, outermost first. */
  rows: (Record<string, unknown> | undefined)[];
  /** Data sources it reads. */
  sources: string[];
  attributes: Record<string, string>;
  /** A data point inside a component: a table cell, a bar, a day of a line. */
  point?: { label?: string; column?: string; row?: Record<string, unknown> };
  /** The block and the elements between it and the selection, to widen it. */
  path: { node: number; tag: string; current: boolean }[];
}

/** An attribute of a component, as its plugin's manifest describes it. */
export interface ComponentAttribute {
  type: 'string' | 'number' | 'boolean' | 'enum' | 'data' | 'column' | 'columns' | 'format' | 'condition' | 'drill' | 'edit' | 'filters' | 'tab' | 'asset';
  description: string;
  required?: boolean;
  values?: string[];
  /** For a column, columns or condition: the attribute naming the data source it reads. */
  of?: string;
  /** For a string: the small language it is written in (formats, lights, tones…), checked when the page is saved. */
  syntax?: AttributeSyntax;
  min?: number;
  max?: number;
  default?: string | number | boolean;
}

/** Where a team's data comes from, as anyone in it sees it. */
export interface TeamData {
  connections: { name: string; kind: string; databases: string[] }[];
  datasets: {
    name: string;
    certified: boolean;
    description: string;
    connection: string;
    parameters: string[];
    built_on?: string[];
    freshness?: 'late' | 'failed' | 'empty';
    /** The daily check of its columns: some are gone or changed type, or it no longer runs. */
    columns_check?: 'changed' | 'failed';
  }[];
  /** A lead: changes them in the team's settings. */
  can_manage: boolean;
  /** An editor or a lead: writes and fixes datasets by hand. */
  can_edit: boolean;
  team: string;
}

/** A component the team's dashboards can use. */
export interface ComponentSpec {
  tag: string;
  title: string;
  description: string;
  attributes: Record<string, ComponentAttribute>;
}

/** A component with its example and the sample data that example reads, to draw it in the library. */
export interface ComponentExample extends ComponentSpec {
  example: string;
  sample: Record<string, { columns: { name: string; type: string }[]; rows: unknown[][] }>;
}

/** Where a data source of a dashboard comes from. */
export interface SourceInfo {
  source: string;
  label: string;
  dataset: string;
  params: Record<string, unknown>;
  description: string | null;
  certified: boolean;
  certified_by: string | null;
  columns: { name: string; type: string }[];
  sql: string | null;
  /** How long its results are kept, in seconds: 0 not at all, null the default (five minutes). */
  cache_seconds: number | null;
  /** The datasets its query is built on, and whether a team lead certified them. */
  based_on: { name: string; certified: boolean }[];
  /** The team's metrics said on its dataset: what a figure of it means, as the team agreed it. */
  metrics: Pick<Metric, 'name' | 'title' | 'definition' | 'column' | 'aggregate' | 'where' | 'status'>[];
}

/** A page of a detail list: its rows from offset on, of total read; truncated, the data has more than was read. */
export interface DrillRows {
  label: string;
  columns: { name: string; type: string; title: string }[];
  rows: unknown[][];
  offset: number;
  total: number;
  truncated: boolean;
}

export interface DashboardData {
  /** As the server used them: a list keeps only what is among its choices now; a search is its text. */
  filters: Record<string, { from: string; to: string; preset: string; previous_from: string; previous_to: string } | { from: number | null; to: number | null } | string[] | string | number>;
  data: Record<string, SourceData>;
  loaded_at: string;
  /** Seconds after which the page reads its data again by itself (some of it is live); null or absent when none is. */
  refresh_seconds?: number | null;
  /** Data sources whose dataset's data is later than expected: the page says so. */
  late?: { source: string; label: string; newest: string | null; within_hours: number }[];
  /** Data sources whose dataset no longer gives some of the columns it was saved with (the daily check). */
  columns_gone?: { source: string; label: string; missing: string[] }[];
  /** The team's calendar for the days the page shows, for time charts that mark it (members only). */
  events?: TeamEvent[];
}

/** Who else has a draft open, and the newest version of it. */
export interface DraftPresence {
  draft_version: number;
  saved_by: { name: string | null; mine: boolean; assistant: boolean; at: string } | null;
  people: { id: string; name: string; editing: boolean; block: string | null }[];
}

/**
 * Where a dashboard is read from: in the app, through a share link, or shared with another team. Its data, its files
 * and the rows behind a figure hang from there (dataPaths): the pages ask for the addresses instead of writing them.
 */
export const dashboardBase = (name: string) => `/api/dashboards/${enc(name)}`;
export const linkBase = (token: string) => `/api/shared/${enc(token)}`;
export const teamShareBase = (id: string) => `/api/team-shares/${enc(id)}`;

/** The addresses under one of those bases, with the filters (and version, tab…) the page reads with. */
export function dataPaths(base: string) {
  return {
    data: (params: URLSearchParams) => `${base}/data?${params.toString()}`,
    pdf: (params: URLSearchParams) => `${base}/pdf?${params.toString()}`,
    /** A source's rows as CSV, or in a format a plugin adds (params format=…). */
    csv: (source: string, params: URLSearchParams) => `${base}/csv/${enc(source)}?${params.toString()}`,
    /** The rows behind a figure: a page of them, or all of them as a file. */
    drill: (name: string, query: string, page: { offset: number; limit: number }) => `${base}/drill/${enc(name)}?${query}&page.offset=${page.offset}&page.limit=${page.limit}`,
    drillFile: (name: string, query: string, format?: string) => `${base}/drill/${enc(name)}/csv?${query}${format ? `&format=${enc(format)}` : ''}`,
  };
}

export const api = {
  /** The person's own accounts in the team's applications. */
  myApps: () => request<{ apps: MyAppAccount[] }>('GET', '/api/me/apps'),
  /** Starts signing in to an application as oneself: the browser goes to the address returned. */
  connectApp: (name: string) => request<{ url: string }>('POST', `/api/me/apps/${enc(name)}/sign-in`, {}),
  disconnectApp: (name: string) => request<{ ok: true }>('DELETE', `/api/me/apps/${enc(name)}`),
  me: () => request<Me>('GET', '/api/me'),
  /** Keeps the person's interface language with their account: other browsers and their emails follow it. */
  setLanguage: (language: Language | null) => request<{ language: Language | null }>('PUT', '/api/me/language', { language }),
  login: (email: string, password: string) => request<{ ok: true } | SecondStep>('POST', '/api/auth/login', { email, password }),
  logout: () => request<{ ok: true }>('POST', '/api/auth/logout', {}),
  switchTeam: (team: string) => request<{ ok: true }>('POST', '/api/me/team', { team }),
  /** The bell: the person's latest notifications, of every team, and how many are unread. */
  notifications: () => request<{ items: NotificationItem[]; unread: number }>('GET', '/api/notifications'),
  readNotifications: (input: { ids: string[] } | { all: true }) => request<{ unread: number }>('POST', '/api/notifications/read', input),
  notificationPrefs: () => request<{ kinds: NotificationPref[] }>('GET', '/api/notifications/prefs'),
  /** In the bell (in_app), by email (comments only), or both. */
  setNotificationPref: (kind: NotificationKind, change: { in_app?: boolean; email?: boolean }) =>
    request<{ kinds: NotificationPref[] }>('PUT', '/api/notifications/prefs', { kind, ...change }),
  dashboards: (scope: string, query: string) =>
    request<{ dashboards: DashboardSummary[] }>('GET', `/api/dashboards?scope=${encodeURIComponent(scope)}&q=${encodeURIComponent(query)}`),
  /** The dashboards the person opened last in the active team, kept with their account. */
  recentDashboards: () => request<{ dashboards: { name: string; title: string; at: string }[] }>('GET', '/api/recent-dashboards'),
  /** The images uploaded to a dashboard, for its editors. */
  assets: (name: string) => request<{ assets: AssetInfo[] }>('GET', `/api/dashboards/${enc(name)}/assets`),
  /** Uploads an image for a dashboard's pages to show; the same image again is the one it has. */
  uploadAsset: (name: string, file: File) =>
    request<AssetInfo>('POST', `/api/dashboards/${enc(name)}/assets?name=${enc(file.name)}`, file, { headers: { 'content-type': file.type || 'application/octet-stream' } }),
  removeAsset: (name: string, id: string) => request<{ removed: boolean }>('DELETE', `/api/dashboards/${enc(name)}/assets/${enc(id)}`),
  setFavourite: (name: string, on: boolean) => request<{ favourite: boolean }>(on ? 'PUT' : 'DELETE', `/api/dashboards/${encodeURIComponent(name)}/favourite`),
  /** A dashboard; `open` when a person reads it (the reading view): it counts as a visit, in their recents and the team's usage. */
  dashboard: (name: string, version?: string, opts: { open?: boolean } = {}) => {
    const query = new URLSearchParams({ ...(version ? { version } : {}), ...(opts.open ? { open: '1' } : {}) }).toString();
    return request<Dashboard>('GET', `/api/dashboards/${encodeURIComponent(name)}${query ? `?${query}` : ''}`);
  },
  /** The threads of comments on a dashboard's blocks, and the people a comment may mention. */
  /** older: the newest threads are listed, and older ones are left out. */
  comments: (name: string) =>
    request<{ threads: CommentThread[]; older?: boolean; can_moderate: boolean; people: CommentPerson[] }>('GET', `/api/dashboards/${encodeURIComponent(name)}/comments`),
  startComment: (name: string, block: string, input: CommentInput) =>
    request<{ thread: CommentThread }>('POST', `/api/dashboards/${encodeURIComponent(name)}/comments`, { block, ...input }),
  replyComment: (name: string, thread: string, input: CommentInput) =>
    request<{ thread: CommentThread }>('POST', `/api/dashboards/${encodeURIComponent(name)}/comments/${encodeURIComponent(thread)}/replies`, input),
  editComment: (name: string, comment: string, input: CommentInput) =>
    request<{ thread: CommentThread }>('PATCH', `/api/dashboards/${encodeURIComponent(name)}/comments/${encodeURIComponent(comment)}`, input),
  deleteComment: (name: string, comment: string) => request<{ thread: CommentThread | null }>('DELETE', `/api/dashboards/${encodeURIComponent(name)}/comments/${encodeURIComponent(comment)}`),
  resolveComment: (name: string, thread: string, resolved: boolean) =>
    request<{ thread: CommentThread }>('PUT', `/api/dashboards/${encodeURIComponent(name)}/comments/${encodeURIComponent(thread)}/resolved`, { resolved }),
  data: (name: string, params: URLSearchParams, signal?: AbortSignal) =>
    request<DashboardData>('GET', `/api/dashboards/${encodeURIComponent(name)}/data?${params.toString()}`, undefined, { signal }),
  /** Changes a row of a table the page lets people change (its "edits"), or adds it; version is the one on screen. */
  changeData: (name: string, edit: string, version: string, key: Record<string, unknown>, values: Record<string, unknown>) =>
    request<{ table: string; inserted: boolean; rows: number }>('POST', `/api/dashboards/${encodeURIComponent(name)}/edits/${encodeURIComponent(edit)}`, { version, key, values }),
  /** A change made by touching the draft; base is the draft version it was made on. */
  edit: (name: string, edit: TouchEdit, base: number, copyLabel: string, force = false) =>
    request<{ version: number }>('POST', `/api/dashboards/${encodeURIComponent(name)}/edit`, { edit, base_version: base, copy_label: copyLabel, ...(force ? { force: true } : {}) }),
  /** This window has the draft open (every few seconds): the newest draft, and who else has it open. */
  presence: (name: string, input: { client: string; editing: boolean; block?: string | null }) =>
    request<DraftPresence>('POST', `/api/dashboards/${encodeURIComponent(name)}/presence`, input),
  /** This window closed the draft (sent even as the page goes away). */
  leaveDraft: (name: string, client: string) =>
    request<unknown>('POST', `/api/dashboards/${encodeURIComponent(name)}/presence`, { client, editing: false, gone: true }, { keepalive: true }),
  /** The design systems the team's dashboards can be drawn with, and the team's default. */
  designSystems: () => request<DesignChoices>('GET', '/api/design-systems'),
  /** The components the team's dashboards can use, with their attributes: the controls to set them by hand. */
  components: () => request<{ components: ComponentSpec[] }>('GET', '/api/components'),
  /** The same, each with its example and the sample data it reads: what the studio's library draws. */
  componentExamples: () => request<{ components: ComponentExample[] }>('GET', '/api/components?examples=1'),
  /** Where the team's data comes from: its connections and datasets, for everyone in the team. */
  teamData: () => request<TeamData>('GET', '/api/data'),
  /** Saves an earlier version as the new draft (undo and redo). */
  revert: (name: string, version: number, base: number) =>
    request<{ version: number }>('POST', `/api/dashboards/${encodeURIComponent(name)}/revert`, { version, base_version: base }),
  versions: (name: string, before?: number) =>
    request<DashboardVersions>('GET', `/api/dashboards/${encodeURIComponent(name)}/versions${before ? `?before=${before}` : ''}`),
  source: (name: string, source: string, version: 'draft' | 'published' | number) =>
    request<SourceInfo>('GET', `/api/dashboards/${encodeURIComponent(name)}/sources/${encodeURIComponent(source)}?version=${version}`),
  areas: () => request<{ areas: { id: string; name: string }[] }>('GET', '/api/areas'),
  /**
   * A page made outside the platform: its files (base64) or a zip, as a new
   * draft dashboard, or a new draft of the page named.
   */
  uploadPage: (input: { name?: string; files?: { path: string; data: string }[]; zip?: string; base_version?: number }) =>
    request<PageSaved>('POST', '/api/pages', input),
  /** A team lead allows a page's files: it may reach the sites it names and open links. */
  allowPage: (name: string, bundle: string) => request<{ allowed: true; sites: string[] }>('POST', `/api/dashboards/${encodeURIComponent(name)}/page/allow`, { bundle }),
  /** A private copy for the caller; the name is chosen by the platform unless given. */
  duplicate: (name: string, copyLabel: string) =>
    request<{ name: string; title: string; version: number }>('POST', `/api/dashboards/${encodeURIComponent(name)}/duplicate`, { copy_label: copyLabel }),
  moveDashboard: (name: string, area: string | null) => request<{ name: string }>('PUT', `/api/dashboards/${encodeURIComponent(name)}/area`, { area }),
  archive: (name: string) => request<{ name: string }>('POST', `/api/dashboards/${encodeURIComponent(name)}/archive`, {}),
  restore: (name: string) => request<{ name: string }>('POST', `/api/dashboards/${encodeURIComponent(name)}/restore`, {}),
  /** The template gallery: the team's templates and those other teams share with it. */
  templates: () => request<{ team: TeamTemplate[]; shared: SharedTemplate[] }>('GET', '/api/templates'),
  /** Offers a published dashboard as a template of the team, with what it is good for; null stops offering it. */
  setTemplate: (name: string, note: string | null) =>
    note === null
      ? request<{ name: string; note: null }>('DELETE', `/api/dashboards/${encodeURIComponent(name)}/template`)
      : request<{ name: string; note: string }>('PUT', `/api/dashboards/${encodeURIComponent(name)}/template`, { note }),
  /** Deletes an archived dashboard and its versions for good. */
  deleteDashboard: (name: string) => request<{ name: string }>('DELETE', `/api/dashboards/${encodeURIComponent(name)}`),
  /** Publishes the draft the person reviewed: version is its number, so a draft that moved since is refused (dashboard.stale). */
  publish: (name: string, visibility: Visibility, version: number) =>
    request<{ ok: true }>('POST', `/api/dashboards/${encodeURIComponent(name)}/publish`, { visibility, version }),
  /** How often it was opened in the last 30 or 90 days, and by how many: for those who may change it. */
  usage: (name: string, days: 30 | 90) => request<DashboardVisits>('GET', `/api/dashboards/${encodeURIComponent(name)}/usage?days=${days}`),
  access: (name: string) => request<DashboardAccess>('GET', `/api/dashboards/${encodeURIComponent(name)}/access`),
  setAccess: (name: string, input: { edit_policy?: 'role' | 'listed'; grants?: { email: string; can_edit: boolean }[] }) =>
    request<DashboardAccess>('PUT', `/api/dashboards/${encodeURIComponent(name)}/access`, input),
  schedules: (name: string) => request<DashboardSchedules>('GET', `/api/dashboards/${encodeURIComponent(name)}/schedules`),
  createSchedule: (name: string, input: ScheduleInput) => request<Schedule>('POST', `/api/dashboards/${encodeURIComponent(name)}/schedules`, input),
  updateSchedule: (id: string, input: Partial<ScheduleInput> & { paused?: boolean }) => request<Schedule>('PUT', `/api/schedules/${encodeURIComponent(id)}`, input),
  deleteSchedule: (id: string) => request<{ ok: true }>('DELETE', `/api/schedules/${encodeURIComponent(id)}`),
  /** "Send it to me": the person's own deliveries of a dashboard, and making one, read as them. */
  personalDeliveries: (name: string) => request<PersonalDeliveries>('GET', `/api/dashboards/${encodeURIComponent(name)}/subscriptions`),
  sendToMe: (name: string, input: { frequency: Frequency; weekday?: number; month_day?: number; hour: number; view?: string; attach_pdf?: boolean }) =>
    request<Schedule>('POST', `/api/dashboards/${encodeURIComponent(name)}/subscriptions`, input),
  /** Every delivery the person sends to themselves, of the team's dashboards. */
  myDeliveries: () => request<{ deliveries: (Schedule & { dashboard: string; title: string })[] }>('GET', '/api/me/subscriptions'),
  /** Sends a delivery now to the person asking only. */
  /** pdf_failed: the test went without the PDF, which could not be made. */
  testSchedule: (id: string) => request<{ sent: true; to: string; pdf_failed?: true; holds?: boolean | null }>('POST', `/api/schedules/${encodeURIComponent(id)}/test`),
  /** While an alert is set: the columns of the sources it may read (null: could not be read), and its condition checked now. */
  checkAlert: (name: string, input: { filters: Record<string, string | string[]>; sources: string[]; condition: AlertCondition | null }, signal?: AbortSignal) =>
    request<{ columns: Record<string, string[] | null>; check: AlertCheck | null }>('POST', `/api/dashboards/${encodeURIComponent(name)}/schedules/check`, input, { signal }),
  /** The person's tokens in the active team, and the most days a new one may last when the organization limits it. */
  tokens: () =>
    request<{
      max_days: number | null;
      tokens: { prefix: string; name: string; created_at: string; last_used_at: string | null; expires_at: string | null; scope?: 'mcp' | 'api' }[];
    }>(
      'GET',
      '/api/tokens',
    ),
  /** A personal token that lasts expiresDays (30, 90 or 365), or until revoked (0): for the assistant (mcp), or for scripts and spreadsheets (api). */
  createToken: (name: string, expiresDays: number, scope: 'mcp' | 'api' = 'mcp') =>
    request<{ token: string; prefix: string; expires_at: string | null; mcp_url: string; api_url?: string }>('POST', '/api/tokens', { name, expires_days: expiresDays, scope }),
  revokeToken: (prefix: string) => request<{ ok: true }>('DELETE', `/api/tokens/${encodeURIComponent(prefix)}`),
};
