/** The person signed in: their account, security, sessions and getting started. */

import type { Language } from '../i18n';
import { type AppSignIn, type InvitationView, type PluginConnectionKind, type Role } from './admin';
import { enc, request, type DataFormat } from './client';

/** What is left before a team can make its first dashboard. */
export interface GettingStartedStatus {
  team: string;
  organization: string;
  connection: boolean;
  ai: boolean;
  dashboard: boolean;
  can_connect: boolean;
  can_set_ai: boolean;
  /** Can import files or load the sample data. */
  can_import: boolean;
}

export const gettingStarted = {
  /** First run: the organization and its first team, with the installation admin as their admin and lead. */
  setup: (organization: string, team: string) => request<{ organization: string; team: string }>('POST', '/api/setup', { organization, team }),
  status: () => request<GettingStartedStatus>('GET', '/api/getting-started'),
};

export interface Me {
  /** language: the one the person keeps with their account; null when they have not chosen one. */
  user: { name: string; email: string; language?: Language | null };
  admin: {
    installation: boolean;
    organizations: { id: string; name: string }[];
    teams: { id: string; name: string; organization: string }[];
  };
  teams: { id: string; name: string; organization: string; role: Role }[];
  active_team: string | null;
  locale: string;
  mcp_url: string;
  /** Formats plugins add to download data in, besides CSV. */
  data_formats?: DataFormat[];
  /** Kinds of database plugins add, for the connection form. */
  connection_kinds?: PluginConnectionKind[];
}

/** What plugins add to this installation, as /api/me says: kept here for the pages that offer it. */
let extras: { formats: DataFormat[]; kinds: PluginConnectionKind[] } = { formats: [], kinds: [] };

export function setInstallationExtras(me: Pick<Me, 'data_formats' | 'connection_kinds'>): void {
  extras = { formats: me.data_formats ?? [], kinds: me.connection_kinds ?? [] };
}

/** Download formats and kinds of database plugins add here. */
export function installationExtras(): { formats: DataFormat[]; kinds: PluginConnectionKind[] } {
  return extras;
}

/** A team application that uses each person's account, and whether this person connected theirs. */
export interface MyAppAccount {
  name: string;
  description: string;
  sign_in: Exclude<AppSignIn, 'team'>;
  connected_at: string | null;
}

/** How long an organization's people stay signed in: hours a session may go unused, and days a personal token may last (null: no limit). */
export interface SessionLimits {
  idle_hours: number;
  token_max_days: number | null;
}

export const account = {
  /** sso: a button with the provider's name, 'discover' (an email first, to find the provider), or null. */
  options: () => request<{ mail: boolean; locale: string; sso?: { label: string } | 'discover' | null }>('GET', '/api/auth/options'),
  /** Starts a single sign-on: where to go to sign in with the provider. */
  ssoStart: (email?: string) => request<{ url: string }>('POST', '/api/auth/sso/start', email ? { email } : {}),
  forgot: (email: string) => request<{ ok: true; mail: boolean }>('POST', '/api/auth/forgot', { email }),
  reset: (token: string) => request<{ email: string }>('GET', `/api/auth/reset/${enc(token)}`),
  setPassword: (token: string, password: string) => request<{ ok: true; email: string }>('POST', '/api/auth/reset', { token, password }),
  invitation: (token: string) => request<InvitationView>('GET', `/api/invitations/${enc(token)}`),
  accept: (token: string, account?: { name: string; password: string }) =>
    request<{ ok: true } | SecondStep>('POST', `/api/invitations/${enc(token)}/accept`, account ?? {}),
  /** The second step of a sign-in: a code from the app, or a recovery code. */
  twoFactor: (ticket: string, code: string) => request<{ ok: true }>('POST', '/api/auth/two-factor', { ticket, code }),
  /** Setting it up to sign in, where the organization requires it: the secret to scan. */
  twoFactorSetup: (ticket: string) => request<TwoFactorSetup>('POST', '/api/auth/two-factor/setup', { ticket }),
  twoFactorConfirm: (ticket: string, code: string) => request<{ recovery_codes: string[] }>('POST', '/api/auth/two-factor/setup/confirm', { ticket, code }),
};

/** A right password with something still to come: a code, or setting up two-step sign-in first. */
export interface SecondStep {
  two_factor: 'code' | 'enroll';
  ticket: string;
}

/** What setting up two-step sign-in shows: the secret, as text and as a QR code (SVG) to scan. */
export interface TwoFactorSetup {
  secret: string;
  uri: string;
  qr_svg: string;
}

export interface TwoFactorStatus {
  enabled: boolean;
  enabled_at: string | null;
  /** An organization of the person's requires it: it cannot be turned off. */
  required: boolean;
  /** Recovery codes not used yet. */
  recovery_left: number;
}

/** The person's own two-step sign-in. */
export const security = {
  status: () => request<TwoFactorStatus>('GET', '/api/me/two-factor'),
  setup: () => request<TwoFactorSetup>('POST', '/api/me/two-factor/setup', {}),
  confirm: (code: string) => request<{ recovery_codes: string[] }>('POST', '/api/me/two-factor/confirm', { code }),
  recovery: (code: string) => request<{ recovery_codes: string[] }>('POST', '/api/me/two-factor/recovery', { code }),
  off: (code: string) => request<{ ok: true }>('POST', '/api/me/two-factor/off', { code }),
  /** Whether the person has a password here that they may change. */
  password: () => request<{ has_password: boolean; allowed: boolean }>('GET', '/api/me/password'),
  /** Changes it with the current one: the person's other sessions and personal tokens end. */
  changePassword: (current: string, password: string) => request<{ ok: true }>('POST', '/api/me/password', { current, password }),
  /** Where the person is signed in. */
  sessions: () => request<{ sessions: OpenSession[] }>('GET', '/api/me/sessions'),
  /** Ends one session, or every other one ('others'). */
  endSessions: (which: string) => request<{ ended: number }>('DELETE', `/api/me/sessions/${enc(which)}`),
};

/** A session of the person's: its browser and system ("Chrome · Windows", or empty), address, start and last use. */
export interface OpenSession {
  id: string;
  current: boolean;
  device: string;
  address: string | null;
  created_at: string;
  last_seen_at: string;
}
