/** Administration of the installation, organizations and teams. */
import type { GuideSuggestion } from '../../../src/shared/api/memory';
import type { ComparedFigure, Verdict } from '../../../src/shared/api/evals';
import type { AiRole, ProbeCheck, ServerKind } from '../../../src/shared/ai';
import type { DesignTokens } from '../../../src/shared/design';
import type { GuideFileProblem, GuideReadMode } from '../../../src/shared/skill';

import type { PluginTexts } from '../i18n';
import { type SessionLimits } from './account';
import { type AiUsage } from './chat';
import { enc, filePath, request, teamPath } from './client';
import { type OwnComponentSummary, type OwnComponentVersion } from './dashboards';
import { type DesignChoices, type DesignSuggestion, type DesignSystem } from './design';
import { type Delivery } from './schedules';
import { type PendingPage } from './sharing';
import type { Role, SsoProtocol, SsoRule, ServiceProvider, Retention } from '../../../src/shared/api/access';
import type { AiProvider, AuditSinkStatus, ChannelKind, TeamChannel, ExtractMode } from '../../../src/shared/api/admin';
import type { PluginConnectionKind } from '../../../src/shared/api/session';
import type { Readership } from '../../../src/shared/api/readership';
export type { DashboardReadership, Readership } from '../../../src/shared/api/readership';
export type { PluginConnectionKind } from '../../../src/shared/api/session';
export type { AiProvider, AuditSinkStatus, ChannelKind, TeamChannel, ExtractMode } from '../../../src/shared/api/admin';
export type { Role, SsoProtocol, SsoRule, ServiceProvider, Retention } from '../../../src/shared/api/access';

export interface Invitation {
  id: string;
  email: string;
  role: Role | null;
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
}

export interface TeamRegion {
  currency: string | null;
  time_zone: string | null;
  locale: string | null;
}

export interface TeamAdmin {
  id: string;
  name: string;
  organization: { id: string; name: string };
  can_manage_organization: boolean;
  mail: boolean;
  /** sso: the organization's single sign-on gave this membership and keeps it up to date. */
  /** two_factor: signs in with a code after the password. */
  members: { email: string; name: string; role: Role; active: boolean; sso?: boolean; two_factor?: boolean; areas: string[] }[];
  invitations: Invitation[];
  areas: { id: string; name: string; members: string[]; dashboards: number }[];
  connections: {
    name: string;
    kind: string;
    url: string;
    username: string;
    databases: string[];
    timeout_s: number;
    max_rows: number;
    /** How many of its queries run at the same time. */
    max_concurrent: number;
    datasets: number;
    health: ConnectionHealth;
    /** Areas that query it otherwise than with the team's database user. */
    access: AreaConnectionAccess[];
    /** The database agent that reaches it, by name; null: the platform reaches it itself. */
    agent?: string | null;
  }[];
  /** The team's database agents: programs in other networks that reach databases for it. */
  agents?: DatabaseAgent[];
  plugins: {
    name: string;
    title: string;
    description: string;
    /** Its title and description in other languages (localized). */
    texts?: PluginTexts<'title' | 'description'>;
    version: string;
    builtin: boolean;
    enabled: boolean;
    components: string[];
    /** What else it adds, for everyone: themes for design systems, kinds of database, file formats. */
    themes?: string[];
    connectors?: string[];
    formats?: string[];
    /** Its connectors and formats are off: whoever runs the server did not allow its server code. */
    server_off?: boolean;
  }[];
  /** Kinds of database plugins add, for the connection form. */
  connection_kinds?: PluginConnectionKind[];
  ai: AiUsage;
  /** Where the team works; each null field takes the installation's (region_defaults). */
  region: TeamRegion;
  region_defaults: { currency: string; time_zone: string; locale: string };
  /** The organization's design systems, and the team's default. */
  design: DesignChoices;
  /** The team's own components (pt-x-…) and their review. */
  own_components: OwnComponentSummary[];
  guides: TeamGuideSummary[];
  datasets: TeamDataset[];
  /** Tools of the team's applications waiting for a lead: new or changed. */
  apps_waiting: number;
  /** Pages made outside the platform waiting for a lead to allow them. */
  pages_waiting: number;
}

/** What a lead decided about a tool of an application. */
export type AppToolClass = 'read' | 'sensitive' | 'action' | 'blocked';

/** What the assistant may do with it now. */
export type AppToolStatus = 'unclassified' | 'enabled' | 'changed' | 'blocked';

export interface AppTool {
  name: string;
  title: string | null;
  description: string;
  input_schema: Record<string, unknown>;
  class: AppToolClass | null;
  status: AppToolStatus;
  /** The version shown: a decision is sent with it, and is refused if the tool changed meanwhile. */
  hash: string;
  /** What the server's annotations suggest. */
  suggestion: AppToolClass | null;
  approved_by: string | null;
  approved_at: string | null;
  max_per_turn: number;
  max_per_day: number;
  calls_24h: number;
  failed_24h: number;
}

/** One of the team's other applications, through its MCP server. */
export interface TeamApp {
  name: string;
  description: string;
  url: string;
  header_name: string | null;
  has_secret: boolean;
  timeout_s: number;
  /** Who the application sees asking: the team's key, or each person's own account (with the team's key as fallback). */
  sign_in: AppSignIn;
  /** People who connected their own account in it. */
  accounts: number;
  checked_at: string | null;
  created_by: string | null;
  tools: AppTool[];
}

export type AppSignIn = 'team' | 'person' | 'person_or_team';

export interface AppCall {
  at: string;
  app: string;
  tool: string;
  by: string | null;
  outcome: 'ok' | 'error' | 'timeout' | 'unreachable' | 'refused';
  error: string | null;
  duration_ms: number;
  bytes: number;
  /** Null for a sensitive tool: its arguments are not kept. */
  args: unknown;
  /** What made it: the assistant reading, an action a person confirmed, or a dataset (a dashboard). */
  source: 'assistant' | 'action' | 'dataset';
}

export interface AppInput {
  name?: string;
  description?: string;
  url?: string;
  /** Null takes the header off. */
  header_name?: string | null;
  secret?: string;
  timeout_s?: number;
  sign_in?: AppSignIn;
}

/** What reading an application's tools again found. */
export interface AppToolChanges {
  added: string[];
  changed: string[];
  removed: string[];
}

/** How a connection has been doing, from the queries the platform ran on it. */
export interface ConnectionHealth {
  status: 'unused' | 'ok' | 'failing';
  last_ok_at: string | null;
  last_error_at: string | null;
  last_error: string | null;
  queries_24h: number;
  errors_24h: number;
  median_ms_24h: number | null;
}

/** One entry of the audit log. */
export interface AuditEntry {
  id: number;
  at: string;
  action: string;
  target: string;
  details: Record<string, unknown>;
  actor: { name: string; email: string } | null;
  team: { id: string; name: string } | null;
}

export interface AuditPage {
  entries: AuditEntry[];
  more: boolean;
}

/** What the activity log is narrowed to: kinds of action (comma-separated, a family ends with a dot), a person's email, days. */
export interface AuditFilters {
  action?: string;
  actor?: string;
  from?: string;
  to?: string;
}

/** The query of a reading of the log: its page and its filters. */
export function auditQuery(before?: number, filters: AuditFilters = {}): string {
  const q = new URLSearchParams();
  if (before) q.set('before', String(before));
  for (const [k, v] of Object.entries(filters)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** A dataset as the team's leads review it. */
export interface TeamDataset {
  name: string;
  description: string;
  connection: string;
  parameters: number;
  columns: number;
  used_by: { name: string; title: string }[];
  updated_at: string;
  updated_by: string | null;
  certified: boolean;
  certified_at: string | null;
  certified_by: string | null;
  /** How long its results are kept for dashboards, in seconds: 0 not at all, null the default (five minutes; 30 seconds for one that reads an application). */
  cache_seconds: number | null;
  /** It reads a tool of one of the team's applications ({{app:…}}). */
  reads_apps: boolean;
  /** The datasets its query selects from ({{dataset:name}}), and those that select from it. */
  based_on: string[];
  base_of: string[];
}

/** How a scheduled thing runs and how it last went. */
interface ScheduledRun {
  id: string;
  frequency: 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
  weekday: number | null;
  month_day: number | null;
  hour: number;
  by: string;
  recipients: number;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  failures: number;
  paused: boolean;
}

/** What a team has scheduled: deliveries and alerts, questions for the analysis assistant, extracts. */
export interface TeamScheduled {
  deliveries: (ScheduledRun & { dashboard: string; title: string; kind: 'delivery' | 'alert'; personal: boolean; outside: number })[];
  investigations: (ScheduledRun & { question: string })[];
  extracts: { id: string; dataset: string; table_name: string; every_minutes: number; next_run_at: string | null; last_run_at: string | null; last_status: string | null; last_error: string | null; paused: boolean }[];
}

/** A dataset saved on a schedule into a table of imported files. */
export interface DatasetExtract {
  id: string;
  dataset: string;
  table: string;
  mode: ExtractMode;
  every_minutes: number;
  /** Days an appended extract keeps; null for a copy. */
  keep_days: number | null;
  /** Whose reading of the dataset it saves. */
  created_by: string | null;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: 'ok' | 'failed' | null;
  last_error: string | null;
  last_rows: number | null;
  /** How its latest runs on a schedule went, newest first. */
  recent?: { ok: boolean; at: string | null }[];
  paused: boolean;
  /** A run that waits for a place or goes on now (they run in the background); null when none does. */
  run_state?: 'queued' | 'running' | null;
  /** An incremental extract: the column and parameter of its watermark, where it stands, and whether it catches up a backlog. */
  incremental?: {
    column: string;
    param: string;
    type: 'date' | 'datetime' | 'int';
    keys: string[];
    overlap_minutes: number;
    start_from: string | null;
    watermark: string | null;
    behind: boolean;
  } | null;
}

/** How a dataset's runs went: the last day, and its latest runs. */
export interface DatasetRuns {
  day: { runs: number; failed: number; median_ms: number | null };
  runs: { at: string; by: string | null; source: string; duration_ms: number; rows: number | null; error: string | null }[];
}

export interface TeamDatasetDetail extends Omit<TeamDataset, 'parameters' | 'columns'> {
  sql: string;
  parameters: { name: string; type: string; description?: string }[];
  columns: { name: string; type: string }[];
}

/** A guide for the assistant, written by the team's leads. */
export interface TeamGuide {
  name: string;
  description: string;
  body: string;
  updated_at: string;
  updated_by: string | null;
}

/** A guide as the team's administration lists it. */
export interface TeamGuideSummary {
  name: string;
  description: string;
  /** Characters of the instructions (SKILL.md). */
  size: number;
  updated_at: string;
  updated_by: string | null;
  /** The files that come with the guide, and their characters. */
  files: number;
  files_size: number;
  /** Files that neither the instructions nor another file name (the reader's "Not mentioned"). */
  unmentioned: number;
}

/** A file that comes with a guide (a skill folder's references, examples, SQL). */
export interface GuideFile {
  path: string;
  size: number;
  /** Its first heading, or a comment on its first line. */
  title: string;
  updated_at: string;
  updated_by: string | null;
  /** How the assistant reads it when it opens it: whole, its outline then one section, or its start then some lines. */
  reads: GuideReadMode;
  /** Whether the guide's instructions or another of its files name it (its path, its name or its folder). */
  mentioned: boolean;
}

/** The lines of a guide that hold every word searched for. */
export interface GuideSearch {
  query: string;
  /** Lines found in all; matches holds the first ones. */
  total: number;
  matches: { guide: string; file: string; line: number; heading?: string; text: string }[];
  /** The words looked for, without case or accents, to mark them in each line. */
  words: string[];
}

/** What importing a skill folder did. */
export interface GuideImport {
  name: string;
  status: 'created' | 'replaced';
  files: number;
  characters: number;
  skipped: { path: string; reason: GuideFileProblem }[];
}

export interface OrganizationAi {
  configured: boolean;
  key_hint: string | null;
  provider: AiProvider;
  /** The API's address, for another provider's model. */
  base_url: string | null;
  model: string;
  /** Another provider's prices, in US dollars per million tokens. */
  price_input: number | null;
  price_output: number | null;
  /** The platform no longer offers the chosen model: the assistant stops until an admin chooses another. */
  model_retired?: boolean;
  team_monthly_limit_usd: number;
  updated_at: string | null;
  models: { id: string; label: string }[];
  teams: { team: string; name: string; used_usd: number; limit_usd: number | null }[];
  /** Where the organization's models run, each with its own key. */
  providers: AiProviderView[];
  /** The model of each task. */
  roles: Record<AiRole, string | null>;
  /** The teams that may choose only some of the offered models, by slug. */
  team_models: Record<string, string[]>;
}

/** What an organization's assistant cost in one month. */
export interface AiSpending {
  /** YYYY-MM. */
  month: string;
  total_usd: number;
  calls: number;
  days: { day: string; usd: number }[];
  teams: { team: string; name: string; usd: number }[];
  people: { name: string | null; email: string | null; usd: number }[];
  models: { model: string; provider: AiProvider | null; usd: number; calls: number }[];
  purposes: { purpose: AiRole | 'probe' | 'eval' | null; usd: number }[];
  tokens: { input: number; output: number; cache_read: number; cache_write: number };
}

/** A team's reference questions asked again with a model. */
export interface TeamEvalRun {
  id: string;
  model: string;
  label: string;
  repeats: number;
  cases: number;
  started_at: string;
  finished_at: string | null;
  /** It ended before every question was asked: an error, or its server process stopped. */
  stopped?: boolean;
  passed: number;
  usd: number;
  /** Why it ran: to try a model, or to check the answers after the team's guides changed. */
  reason?: 'model' | 'guide';
  /** Of the verified answers asked again, how many, and how many gave the same figures. */
  verified?: number;
  unchanged?: number;
  results: {
    /** The reference question's conversation. */
    case_id?: string;
    question: string;
    attempt: number;
    passed: boolean;
    checks: { answered: boolean; cited: boolean; no_error: boolean; within_budget: boolean };
    /** The share of the reference figures found again; null when the reference has none. */
    figures: number | null;
    usd: number;
    steps: number;
    seconds: number;
    conversation_id: string | null;
    /** A verified answer against the new one, by arithmetic: same, differs, or failed (no answer); null when not verified. */
    verdict?: Verdict | null;
    compared?: ComparedFigure[] | null;
  }[];
}

export interface AiModelView {
  id: string;
  /** As the provider writes it. */
  model: string;
  label: string;
  /** What people see: the label, Claude's name, or the model. */
  name: string;
  price_input: number | null;
  price_output: number | null;
  /** People may choose it for a conversation. */
  offered: boolean;
  retired: boolean;
  /** The most output tokens it gives, when the admin said. */
  max_output_tokens: number | null;
  /** Its last test, and when it ran. */
  probe: ProbeCheck[] | null;
  probed_at: string | null;
}

export interface AiProviderView {
  id: string;
  name: string;
  kind: AiProvider;
  /** What an OpenAI-compatible server takes. */
  server: ServerKind;
  base_url: string | null;
  key_hint: string | null;
  updated_at: string;
  models: AiModelView[];
}

/** How an area queries a connection when not with the team's database user: one of its own, or none. */
export interface AreaConnectionAccess {
  area: string;
  area_name: string;
  access: 'own' | 'none';
  username: string | null;
}

export interface OrganizationAdmin {
  id: string;
  name: string;
  mail: boolean;
  admins: { email: string; name: string }[];
  invitations: Invitation[];
  teams: { id: string; name: string; members: number; leads: string[] }[];
  /** Whether people may create share links, and how many work now. */
  share_links: boolean;
  /** Its teams may post outside the platform (Slack, Teams, a webhook). */
  channels: boolean;
  /** Whether its teams' leads see who read each dashboard, or counts only. */
  usage_names: boolean;
  /** Members who sign in with a password also need a code from an app. */
  require_two_factor?: boolean;
  /** How long a session may go unused and a personal token may last. */
  sessions?: SessionLimits;
  /** How long it keeps assistant conversations, the query log and the activity log, in days; null as long as it exists. */
  retention?: Retention;
  active_share_links: number;
  /** Email domains scheduled deliveries may go to outside the teams, and how many addresses get them. */
  delivery_domains: string[];
  outside_recipients: number;
  design_systems: DesignSystem[];
  /** Themes plugins offer, to add as design systems. */
  plugin_themes?: PluginTheme[];
  /** Email domains the organization showed are its own, or is showing: single sign-on names only verified ones. */
  domains?: OrgDomain[];
  /** This person administers the installation: they may accept a domain without its DNS record. */
  can_verify_by_hand?: boolean;
  /** The organization's single sign-on, null when it has none; the redirect URI its provider must know. */
  sso: SsoSettings | null;
  sso_redirect_uri: string;
  sso_service_provider: ServiceProvider;
  /** The organization's directory (SCIM): its address, its token, and the people and groups it keeps. */
  scim?: ScimStatus;
}

/** An email domain of an organization: verified, or waiting for the TXT record that shows it is theirs. */
export interface OrgDomain {
  domain: string;
  verified: boolean;
  verified_at: string | null;
  /** By its TXT record, by an installation admin, or named by single sign-on before domains were verified. */
  method: 'dns' | 'admin' | 'earlier' | null;
  record: { type: 'TXT'; name: string; value: string } | null;
}

export interface ScimStatus {
  url: string;
  token: { prefix: string; created_at: string; last_used_at: string | null } | null;
  people: { active: number; inactive: number };
  groups: number;
  /** It works within the single sign-on's domains, with its group rules: without one it refuses. */
  ready: boolean;
}

/** A theme a plugin offers, to add as a design system of the organization. */
export interface PluginTheme {
  plugin: string;
  plugin_title: string;
  id: string;
  name: string;
  description: string;
  tokens: DesignTokens;
  /** Its name and description, and its plugin's title, in other languages (localized). */
  texts?: PluginTexts<'name' | 'description'>;
  plugin_texts?: PluginTexts<'title' | 'description'>;
}

export interface SsoSettings {
  protocol: SsoProtocol;
  /** OpenID Connect: the issuer. SAML: the provider's entity id. */
  issuer: string;
  client_id: string;
  has_secret: boolean;
  label: string;
  domains: string[];
  groups_claim: string;
  rules: SsoRule[];
  required: boolean;
  enabled: boolean;
  redirect_uri: string;
  /** SAML: where people sign in at the provider, where its metadata was read from, and its certificates. */
  saml: { sso_url: string; metadata_url: string; certificates: { subject: string; valid_to: string; expired: boolean }[] } | null;
  service_provider: ServiceProvider;
  updated_at: string;
}

export interface SsoInput {
  protocol: SsoProtocol;
  issuer: string;
  client_id: string;
  /** Empty: keep the one saved. */
  client_secret: string;
  /** SAML, one of three: the address of the provider's metadata, its metadata pasted, or its entity id, sign-in address and certificate. */
  metadata_url?: string;
  metadata_xml?: string;
  entity_id?: string;
  sso_url?: string;
  /** Empty: keep the ones saved. */
  certificate?: string;
  label: string;
  domains: string;
  groups_claim: string;
  rules: SsoRule[];
  required: boolean;
  enabled: boolean;
}

export interface InstallationAdmin {
  mail: boolean;
  organizations: { id: string; name: string; teams: number; admins: string[] }[];
  people: { email: string; name: string; installation_admin: boolean; active: boolean; deactivated?: boolean; teams: string[]; admin_of: string[] }[];
}

export interface InvitationView {
  email: string;
  kind: 'team' | 'organization';
  role: Role | null;
  team: string | null;
  organization: string;
  invited_by: string | null;
  expires_at: string;
  status: 'open' | 'expired' | 'used';
  account_exists: boolean;
  /** Its organization signs in this email's domain with single sign-on only: a new account gets no password. */
  sso_required: boolean;
  signed_in_as: string | null;
}

export interface DatabaseAgent {
  name: string;
  prefix: string;
  created_at: string;
  last_seen_at: string | null;
  /** It asked for work in the last 45 seconds. */
  online: boolean;
  version: string | null;
  host: string | null;
  /** The addresses it says it reaches. */
  allow: string[];
  connections: string[];
}

export interface ConnectionInput {
  name?: string;
  url?: string;
  username?: string;
  password?: string;
  /** The team's agent that reaches it; '' for none (the platform reaches it itself). */
  agent?: string;
  databases?: string[];
  timeout_s?: number;
  max_rows?: number;
  max_concurrent?: number;
}

/** What a plugin adds, in the gallery's words. */
export type PluginAdds = 'components' | 'themes' | 'connectors' | 'formats';

/** The installation's plugins and its gallery, for the installation's admins. */
export interface PluginsAdmin {
  installed: {
    name: string;
    version: string;
    title: string;
    description: string;
    /** Its title and description in other languages (localized). */
    texts?: PluginTexts<'title' | 'description'>;
    source: 'shipped' | 'installed';
    adds: PluginAdds[];
    server: boolean;
    server_runs: boolean;
    /** Removed from the folder: it goes at the next start. */
    removed: boolean;
    /** Another version on disk: it loads at the next start. */
    next_version: string | null;
  }[];
  /** On disk and not running: installed since the server started, or skipped when it started (and why). */
  pending: { name: string; version: string; skipped: string | null }[];
  gallery: {
    url: string;
    error: string | null;
    problems: string[];
    plugins: {
      name: string;
      version: string;
      title: string;
      description: string;
      author?: string;
      homepage?: string;
      license?: string;
      adds: PluginAdds[];
      server: boolean;
      status: 'available' | 'installed' | 'update' | 'shipped';
    }[];
  } | null;
  server_plugins: string[];
}

export const admin = {
  installation: () => request<InstallationAdmin>('GET', '/api/admin/installation'),
  plugins: () => request<PluginsAdmin>('GET', '/api/admin/plugins'),
  installPlugin: (name: string, upgrade = false) =>
    request<{ name: string; version: string; replaced: string | null; server: boolean; server_runs: boolean }>('POST', '/api/admin/plugins/install', { name, upgrade }),
  removePlugin: (name: string) => request<{ ok: true }>('DELETE', `/api/admin/plugins/${enc(name)}`),
  createOrganization: (name: string, id?: string) => request<{ id: string; name: string }>('POST', '/api/admin/organizations', { name, id }),
  resetLink: (email: string) => request<{ email: string; url: string; expires_at: string }>('POST', '/api/admin/people/reset-link', { email }),

  organization: (org: string) => request<OrganizationAdmin>('GET', `/api/admin/orgs/${enc(org)}`),
  createTeam: (org: string, name: string, id?: string) =>
    request<{ id: string; name: string; ref: string }>('POST', `/api/admin/orgs/${enc(org)}/teams`, { name, id }),
  renameTeam: (org: string, team: string, change: { name?: string; id?: string }) =>
    request<{ id: string; name: string; ref: string }>('PATCH', `/api/admin/orgs/${enc(org)}/teams/${enc(team)}`, change),
  inviteAdmin: (org: string, email: string) => request<Delivery>('POST', `/api/admin/orgs/${enc(org)}/invitations`, { email }),
  renewAdminInvitation: (org: string, id: string) => request<Delivery>('POST', `/api/admin/orgs/${enc(org)}/invitations/${enc(id)}/renew`, {}),
  withdrawAdminInvitation: (org: string, id: string) => request<{ ok: true }>('DELETE', `/api/admin/orgs/${enc(org)}/invitations/${enc(id)}`),
  removeAdmin: (org: string, email: string) => request<{ ok: true }>('DELETE', `/api/admin/orgs/${enc(org)}/admins/${enc(email)}`),

  team: (team: string) => request<TeamAdmin>('GET', teamPath(team)),
  invite: (team: string, email: string, role: Role) => request<Delivery>('POST', `${teamPath(team)}/invitations`, { email, role }),
  renewInvitation: (team: string, id: string) => request<Delivery>('POST', `${teamPath(team)}/invitations/${enc(id)}/renew`, {}),
  withdrawInvitation: (team: string, id: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/invitations/${enc(id)}`),
  setRole: (team: string, email: string, role: Role) => request<{ ok: true }>('PATCH', `${teamPath(team)}/members/${enc(email)}`, { role }),
  removeMember: (team: string, email: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/members/${enc(email)}`),
  createArea: (team: string, name: string) => request<{ id: string; name: string }>('POST', `${teamPath(team)}/areas`, { name }),
  renameArea: (team: string, area: string, name: string) => request<{ ok: true }>('PATCH', `${teamPath(team)}/areas/${enc(area)}`, { name }),
  deleteArea: (team: string, area: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/areas/${enc(area)}`),
  addToArea: (team: string, area: string, email: string) => request<{ ok: true }>('PUT', `${teamPath(team)}/areas/${enc(area)}/members/${enc(email)}`),
  removeFromArea: (team: string, area: string, email: string) =>
    request<{ ok: true }>('DELETE', `${teamPath(team)}/areas/${enc(area)}/members/${enc(email)}`),
  checkConnection: (team: string, input: ConnectionInput) => request<{ databases: string[] }>('POST', `${teamPath(team)}/connections/check`, input),
  createConnection: (team: string, input: ConnectionInput) => request<{ ok: true; extra: string[] }>('POST', `${teamPath(team)}/connections`, input),
  updateConnection: (team: string, name: string, input: ConnectionInput) =>
    request<{ ok: true; extra: string[] }>('PATCH', `${teamPath(team)}/connections/${enc(name)}`, input),
  testConnection: (team: string, name: string) =>
    request<{ ok: true; missing: string[]; extra: string[] }>('POST', `${teamPath(team)}/connections/${enc(name)}/test`, {}),
  deleteConnection: (team: string, name: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/connections/${enc(name)}`),
  /** A database agent of the team, and its token: shown once. */
  createAgent: (team: string, name: string) => request<{ name: string; token: string; prefix: string }>('POST', `${teamPath(team)}/agents`, { name }),
  rotateAgentToken: (team: string, name: string) => request<{ name: string; token: string; prefix: string }>('POST', `${teamPath(team)}/agents/${enc(name)}/token`, {}),
  deleteAgent: (team: string, name: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/agents/${enc(name)}`),
  /** The team's applications (MCP servers), their tools and the latest calls. */
  apps: (team: string) => request<{ apps: TeamApp[]; calls: AppCall[] }>('GET', `${teamPath(team)}/apps`),
  createApp: (team: string, input: AppInput) => request<{ ok: true; tools: number; needs_account?: true }>('POST', `${teamPath(team)}/apps`, input),
  updateApp: (team: string, name: string, input: AppInput) => request<{ ok: true } & AppToolChanges>('PATCH', `${teamPath(team)}/apps/${enc(name)}`, input),
  deleteApp: (team: string, name: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/apps/${enc(name)}`),
  refreshApp: (team: string, name: string) => request<{ ok: true } & AppToolChanges>('POST', `${teamPath(team)}/apps/${enc(name)}/refresh`, {}),
  /** A lead's decision about a tool, for the version it has now, and its limits. */
  classifyTool: (team: string, app: string, tool: string, body: { class: AppToolClass; max_per_turn?: number; max_per_day?: number; hash?: string }) =>
    request<{ ok: true; status: AppToolStatus }>('PUT', `${teamPath(team)}/apps/${enc(app)}/tools/${enc(tool)}`, body),
  /** The same decision about several tools at once. */
  classifyTools: (team: string, app: string, tools: string[], cls: AppToolClass, hashes?: Record<string, string>) =>
    request<{ ok: true; decided: number }>('PUT', `${teamPath(team)}/apps/${enc(app)}/tools`, { tools, class: cls, ...(hashes ? { hashes } : {}) }),
  /** An area queries the connection as a database user of its own (tried first), or not at all. */
  setAreaAccess: (team: string, conn: string, area: string, body: { access: 'own'; username: string; password: string } | { access: 'none' }) =>
    request<{ access: 'own' | 'none'; missing: string[] }>('PUT', `${teamPath(team)}/connections/${enc(conn)}/access/${enc(area)}`, body),
  /** The area queries the connection with the team's database user again. */
  clearAreaAccess: (team: string, conn: string, area: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/connections/${enc(conn)}/access/${enc(area)}`),
  setShareLinks: (org: string, enabled: boolean) => request<{ enabled: boolean }>('PUT', `/api/admin/orgs/${enc(org)}/share-links`, { enabled }),
  setChannelsAllowed: (org: string, allowed: boolean) => request<{ allowed: boolean }>('PUT', `/api/admin/orgs/${enc(org)}/channels`, { allowed }),
  /** The team's channels outside the platform, and whether its organization allows them. */
  channels: (team: string) => request<{ allowed: boolean; channels: TeamChannel[] }>('GET', `${teamPath(team)}/channels`),
  createChannel: (team: string, input: { name: string; kind: ChannelKind; url: string }) =>
    request<{ id: string; name: string; kind: ChannelKind; host: string; signing_key?: string }>('POST', `${teamPath(team)}/channels`, input),
  /** A new name, address or signing key, keeping the channel; a new key comes back this once. */
  updateChannel: (team: string, id: string, input: { name?: string; url?: string; new_key?: boolean }) =>
    request<{ id: string; name: string; kind: ChannelKind; host: string; signing_key?: string }>('PUT', `${teamPath(team)}/channels/${enc(id)}`, input),
  deleteChannel: (team: string, id: string) => request<{ id: string }>('DELETE', `${teamPath(team)}/channels/${enc(id)}`),
  testChannel: (team: string, id: string) => request<{ ok: boolean; error?: string | null }>('POST', `${teamPath(team)}/channels/${enc(id)}/test`, {}),
  setTwoFactorRequired: (org: string, required: boolean) => request<{ required: boolean }>('PUT', `/api/admin/orgs/${enc(org)}/two-factor`, { required }),
  setRetention: (org: string, retention: Partial<Retention>) => request<Retention>('PUT', `/api/admin/orgs/${enc(org)}/retention`, retention),
  /** Changes either limit; a token limit shortens the tokens that last longer (how many it shortened comes back). */
  setSessionLimits: (org: string, limits: Partial<SessionLimits>) =>
    request<SessionLimits & { tokens_shortened: number }>('PUT', `/api/admin/orgs/${enc(org)}/sessions`, limits),
  /** Takes two-step sign-in off a member who lost their phone and recovery codes (organization admins). */
  resetTwoFactor: (team: string, email: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/members/${enc(email)}/two-factor`),
  /** Domains as typed (separated by commas or spaces); the answer has them as saved. */
  setDeliveryDomains: (org: string, domains: string) => request<{ domains: string[] }>('PUT', `/api/admin/orgs/${enc(org)}/delivery-domains`, { domains }),
  /** A new design system of the organization (no id) or a change to one; the answer has it as saved. */
  saveDesignSystem: (org: string, id: string | null, input: { name: string; tokens: DesignTokens }) =>
    id === null
      ? request<DesignSystem>('POST', `/api/admin/orgs/${enc(org)}/design-systems`, input)
      : request<DesignSystem>('PUT', `/api/admin/orgs/${enc(org)}/design-systems/${enc(id)}`, input),
  deleteDesignSystem: (org: string, id: string) => request<{ ok: true }>('DELETE', `/api/admin/orgs/${enc(org)}/design-systems/${enc(id)}`),
  /** The style of a picture (a report, a page) as design tokens, for an admin to review: nothing is saved. */
  designFromImage: (org: string, file: File, language: string) =>
    request<DesignSuggestion>('POST', `/api/admin/orgs/${enc(org)}/design-systems/from-image?language=${enc(language)}`, file, {
      headers: { 'content-type': file.type || 'application/octet-stream' },
    }),
  ownComponent: (team: string, tag: string) => request<{ tag: string; versions: OwnComponentVersion[] }>('GET', `${teamPath(team)}/components/${enc(tag)}`),
  /** A lead approves or rejects the version waiting for review. */
  reviewComponent: (team: string, tag: string, version: number, decision: 'approve' | 'reject', note: string) =>
    request<{ tag: string; versions: OwnComponentVersion[] }>('POST', `${teamPath(team)}/components/${enc(tag)}/${version}/review`, { decision, note }),
  deleteComponent: (team: string, tag: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/components/${enc(tag)}`),
  /** Pages made outside the platform waiting for a lead: their files, at a folder they can be opened from. */
  pendingPages: (team: string) => request<{ pages: PendingPage[] }>('GET', `${teamPath(team)}/pages`),
  allowPendingPage: (team: string, bundle: string) => request<{ allowed: true; sites: string[] }>('POST', `${teamPath(team)}/pages/${enc(bundle)}/allow`, {}),
  /** Saves the organization's single sign-on, once the server checked that its provider answers. */
  addDomain: (org: string, domain: string) => request<OrgDomain>('POST', `/api/admin/orgs/${enc(org)}/domains`, { domain }),
  verifyDomain: (org: string, domain: string, byHand = false) =>
    request<OrgDomain>('POST', `/api/admin/orgs/${enc(org)}/domains/${enc(domain)}/verify`, byHand ? { by_hand: true } : {}),
  removeDomain: (org: string, domain: string) => request<{ ok: true }>('DELETE', `/api/admin/orgs/${enc(org)}/domains/${enc(domain)}`),
  saveSso: (org: string, input: SsoInput) => request<SsoSettings>('PUT', `/api/admin/orgs/${enc(org)}/sso`, input),
  removeSso: (org: string) => request<{ ok: true }>('DELETE', `/api/admin/orgs/${enc(org)}/sso`),
  /** A new token for the organization's directory, replacing the one it had: shown once. */
  createScimToken: (org: string) => request<{ token: string; prefix: string }>('POST', `/api/admin/orgs/${enc(org)}/scim-token`, {}),
  removeScimToken: (org: string) => request<{ ok: true }>('DELETE', `/api/admin/orgs/${enc(org)}/scim-token`),
  /** The design system the team's dashboards use unless they pick another; null: the platform's look. */
  setTeamDesignSystem: (team: string, design: string | null) => request<{ design: string | null }>('PUT', `${teamPath(team)}/design-system`, { design }),
  /** Deletes or renames a dataset no dashboard uses. */
  deleteDataset: (team: string, name: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/datasets/${enc(name)}`),
  renameDataset: (team: string, name: string, next: string) => request<{ ok: true }>('PATCH', `${teamPath(team)}/datasets/${enc(name)}`, { name: next }),
  /** Where the team works: currency, time zone and number and date format; empty fields take the installation's. */
  setTeamRegion: (team: string, region: TeamRegion) => request<TeamRegion>('PUT', `${teamPath(team)}/region`, region),
  setPlugin: (team: string, plugin: string, enabled: boolean) =>
    request<{ ok: true }>(enabled ? 'PUT' : 'DELETE', `${teamPath(team)}/plugins/${enc(plugin)}`),
  dataset: (team: string, name: string) => request<TeamDatasetDetail>('GET', `${teamPath(team)}/datasets/${enc(name)}`),
  datasetRuns: (team: string, name: string) => request<DatasetRuns>('GET', `${teamPath(team)}/datasets/${enc(name)}/runs`),
  /** Datasets saved on a schedule into tables of imported files. */
  extracts: (team: string) => request<{ extracts: DatasetExtract[] }>('GET', `${teamPath(team)}/extracts`),
  /** Everything the team has scheduled, for its leads. */
  scheduled: (team: string) => request<TeamScheduled>('GET', `${teamPath(team)}/scheduled`),
  /** Who reads what in the team, over the last 30 or 90 days. */
  readership: (team: string, days: 30 | 90) => request<Readership>('GET', `${teamPath(team)}/usage?days=${days}`),
  /** Archives a dashboard of that team, whichever team the session has open. */
  archiveDashboard: (team: string, name: string) => request<{ name: string }>('POST', `${teamPath(team)}/dashboards/${enc(name)}/archive`, {}),
  setReaderNames: (org: string, on: boolean) => request<{ on: boolean }>('PUT', `/api/admin/orgs/${enc(org)}/usage-names`, { on }),
  pauseScheduled: (team: string, kind: 'deliveries' | 'investigations', id: string, paused: boolean) =>
    request<{ id: string; paused: boolean }>('PATCH', `${teamPath(team)}/scheduled/${kind}/${enc(id)}`, { paused }),
  deleteScheduled: (team: string, kind: 'deliveries' | 'investigations', id: string) => request<{ id: string }>('DELETE', `${teamPath(team)}/scheduled/${kind}/${enc(id)}`),
  createExtract: (
    team: string,
    input: {
      dataset: string;
      table: string;
      mode: ExtractMode;
      every_minutes: number;
      keep_days?: number;
      incremental?: { column: string; param: string; start_from: string; keys?: string[]; overlap_minutes?: number };
    },
  ) => request<{ extract: DatasetExtract }>('POST', `${teamPath(team)}/extracts`, input),
  /** read_from (an incremental extract): the rows from that value on leave its table, and its next run, at once, reads them again. */
  updateExtract: (team: string, id: string, input: { every_minutes?: number; keep_days?: number; paused?: boolean; read_from?: string }) =>
    request<{ extract: DatasetExtract }>('PATCH', `${teamPath(team)}/extracts/${enc(id)}`, input),
  deleteExtract: (team: string, id: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/extracts/${enc(id)}`),
  /** Runs it now; its next run is a whole interval later. */
  runExtract: (team: string, id: string) => request<{ extract: DatasetExtract }>('POST', `${teamPath(team)}/extracts/${enc(id)}/run`, {}),
  certifyDataset: (team: string, name: string, on: boolean) =>
    request<{ ok: true }>(on ? 'PUT' : 'DELETE', `${teamPath(team)}/datasets/${enc(name)}/certified`),
  /** How long dashboards are served a dataset's results before its query runs again; null is the default. */
  setDatasetCache: (team: string, name: string, seconds: number | null) =>
    request<{ seconds: number | null }>('PUT', `${teamPath(team)}/datasets/${enc(name)}/cache`, { seconds }),
  guide: (team: string, name: string) => request<TeamGuide>('GET', `${teamPath(team)}/guides/${enc(name)}`),
  createGuide: (team: string, guide: { name: string; description: string; body: string }) =>
    request<{ name: string; status: 'created' }>('POST', `${teamPath(team)}/guides`, guide),
  updateGuide: (team: string, name: string, guide: { name: string; description: string; body: string }) =>
    request<{ name: string; status: 'updated' }>('PUT', `${teamPath(team)}/guides/${enc(name)}`, guide),
  deleteGuide: (team: string, name: string) => request<{ ok: true }>('DELETE', `${teamPath(team)}/guides/${enc(name)}`),
  /** Imports a skill folder; replace swaps a guide of the same name for it. */
  importGuide: (team: string, files: { path: string; text: string }[], replace: boolean) =>
    request<GuideImport>('POST', `${teamPath(team)}/guides/import`, { files, replace }),
  /** A guide's files, and the paths removed from it that its next import leaves out. */
  guideFiles: (team: string, name: string) => request<{ files: GuideFile[]; removed: string[] }>('GET', `${teamPath(team)}/guides/${enc(name)}/files`),
  /** Lets the files removed from a guide come back with its next import. */
  allowRemovedFiles: (team: string, name: string) => request<{ allowed: number }>('DELETE', `${teamPath(team)}/guides/${enc(name)}/removed`),
  /** Where the guide downloads as its skill folder, zipped. */
  guideZipUrl: (team: string, name: string) => `${teamPath(team)}/guides/${enc(name)}/zip`,
  guideFile: (team: string, name: string, path: string) =>
    request<GuideFile & { body: string }>('GET', `${teamPath(team)}/guides/${enc(name)}/files/${filePath(path)}`),
  deleteGuideFile: (team: string, name: string, path: string) =>
    request<{ ok: true }>('DELETE', `${teamPath(team)}/guides/${enc(name)}/files/${filePath(path)}`),
  /** The lines of one guide (its instructions and files) that hold every word of q. */
  searchGuide: (team: string, name: string, q: string, signal?: AbortSignal) =>
    request<GuideSearch>('GET', `${teamPath(team)}/guides/${enc(name)}/search?q=${enc(q)}`, undefined, { signal }),
  organizationAudit: (org: string, before?: number, filters?: AuditFilters) => request<AuditPage>('GET', `/api/admin/orgs/${enc(org)}/audit${auditQuery(before, filters)}`),
  teamAudit: (team: string, before?: number, filters?: AuditFilters) => request<AuditPage>('GET', `${teamPath(team)}/audit${auditQuery(before, filters)}`),
  /** Where the log is downloaded as CSV, with the same filters. */
  organizationAuditCsv: (org: string, filters?: AuditFilters) => `/api/admin/orgs/${enc(org)}/audit.csv${auditQuery(undefined, filters)}`,
  teamAuditCsv: (team: string, filters?: AuditFilters) => `${teamPath(team)}/audit.csv${auditQuery(undefined, filters)}`,
  /** Where the organization sends its log as it grows, and how far the receiver got. */
  auditSink: (org: string) => request<{ sink: AuditSinkStatus | null }>('GET', `/api/admin/orgs/${enc(org)}/audit-sink`),
  setAuditSink: (org: string, url: string) => request<{ host: string; signing_key: string }>('PUT', `/api/admin/orgs/${enc(org)}/audit-sink`, { url }),
  removeAuditSink: (org: string) => request<{ ok: true }>('DELETE', `/api/admin/orgs/${enc(org)}/audit-sink`),
  organizationAi: (org: string) => request<OrganizationAi>('GET', `/api/admin/orgs/${enc(org)}/ai`),
  saveOrganizationAi: (
    org: string,
    input: {
      api_key?: string;
      model?: string;
      team_monthly_limit_usd?: number;
      provider?: AiProvider;
      base_url?: string;
      price_input?: number | null;
      price_output?: number | null;
    },
  ) =>
    request<OrganizationAi>('PUT', `/api/admin/orgs/${enc(org)}/ai`, input),
  removeOrganizationAi: (org: string) => request<{ ok: true }>('DELETE', `/api/admin/orgs/${enc(org)}/ai`),
  setTeamAiLimit: (org: string, team: string, limit: number | null) =>
    request<{ ok: true }>('PUT', `/api/admin/orgs/${enc(org)}/teams/${enc(team)}/ai`, { limit_usd: limit }),
  teamEvals: (team: string) =>
    request<{
      runs: TeamEvalRun[];
      cases: number;
      verified?: number;
      analysis_model?: string | null;
      models: { id: string; label: string; provider: string }[];
      max_usd_per_question: number;
      max_repeats: number;
    }>(
      'GET',
      `${teamPath(team)}/evals`,
    ),
  /** Notes for the team's guides proposed in conversations: those waiting for a lead, and the last 90 days'. */
  guideSuggestions: (team: string) => request<{ pending: GuideSuggestion[]; recent: GuideSuggestion[] }>('GET', `${teamPath(team)}/guide-suggestions`),
  /** Adds a suggestion to a guide (as it is, or with text changed) or rejects it. */
  decideSuggestion: (team: string, id: string, input: { accept: boolean; guide?: string; text?: string }) =>
    request<{ suggestion: GuideSuggestion }>('POST', `${teamPath(team)}/guide-suggestions/${enc(id)}`, input),
  startEval: (team: string, input: { model_id: string; repeats: number; reason?: 'model' | 'guide' }) => request<{ id: string; cases: number; max_usd: number }>('POST', `${teamPath(team)}/evals`, input),
  aiSpending: (org: string, month?: string) => request<AiSpending>('GET', `/api/admin/orgs/${enc(org)}/ai/usage${month ? `?month=${enc(month)}` : ''}`),
  addAiProvider: (org: string, input: { kind: AiProvider; name?: string; base_url?: string; api_key?: string; server?: ServerKind }) =>
    request<OrganizationAi & { id: string }>('POST', `/api/admin/orgs/${enc(org)}/ai/providers`, input),
  updateAiProvider: (org: string, id: string, input: { name?: string; base_url?: string; api_key?: string; server?: ServerKind }) =>
    request<OrganizationAi>('PATCH', `/api/admin/orgs/${enc(org)}/ai/providers/${enc(id)}`, input),
  removeAiProvider: (org: string, id: string) => request<OrganizationAi>('DELETE', `/api/admin/orgs/${enc(org)}/ai/providers/${enc(id)}`),
  addAiModel: (
    org: string,
    provider: string,
    input: { model: string; label?: string; price_input?: number | null; price_output?: number | null; offered?: boolean; max_output_tokens?: number | null },
  ) =>
    request<OrganizationAi & { id: string }>('POST', `/api/admin/orgs/${enc(org)}/ai/providers/${enc(provider)}/models`, input),
  updateAiModel: (
    org: string,
    id: string,
    input: { label?: string; price_input?: number | null; price_output?: number | null; offered?: boolean; max_output_tokens?: number | null },
  ) =>
    request<OrganizationAi>('PATCH', `/api/admin/orgs/${enc(org)}/ai/models/${enc(id)}`, input),
  /** Tests a model with a few tiny calls; what passed is kept with it. */
  testAiModel: (org: string, id: string) => request<OrganizationAi>('POST', `/api/admin/orgs/${enc(org)}/ai/models/${enc(id)}/test`),
  removeAiModel: (org: string, id: string) => request<OrganizationAi>('DELETE', `/api/admin/orgs/${enc(org)}/ai/models/${enc(id)}`),
  setAiRoles: (org: string, roles: Partial<Record<AiRole, string>>) => request<OrganizationAi>('PUT', `/api/admin/orgs/${enc(org)}/ai/roles`, { roles }),
  setTeamAiModels: (org: string, team: string, models: string[]) =>
    request<OrganizationAi>('PUT', `/api/admin/orgs/${enc(org)}/teams/${enc(team)}/ai/models`, { models }),
};
