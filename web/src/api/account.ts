/** The person signed in: their account, security, sessions and getting started. */

import { type AppSignIn, type InvitationView } from './admin';
import { enc, request } from './client';
import type { OpenSession } from '../../../src/shared/api/access';
import type { DataFormat, GettingStartedStatus, Me, PluginConnectionKind } from '../../../src/shared/api/session';
export type { GettingStartedStatus, Me } from '../../../src/shared/api/session';
export type { SessionLimits, OpenSession } from '../../../src/shared/api/access';

export const gettingStarted = {
  /** First run: the organization and its first team, with the installation admin as their admin and lead. */
  setup: (organization: string, team: string) => request<{ organization: string; team: string }>('POST', '/api/setup', { organization, team }),
  status: () => request<GettingStartedStatus>('GET', '/api/getting-started'),
};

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

export const account = {
  /** sso: a button with the provider's name, 'discover' (an email first, to find the provider), or null. */
  options: () => request<{ mail: boolean; locale: string; sso?: { label: string } | 'discover' | null }>('GET', '/api/auth/options'),
  /** Starts a single sign-on: where to go to sign in with the provider. */
  ssoStart: (email?: string) => request<{ url: string }>('POST', '/api/auth/sso/start', email ? { email } : {}),
  forgot: (email: string) => request<{ ok: true; mail: boolean }>('POST', '/api/auth/forgot', { email }),
  reset: (token: string) => request<{ email: string }>('GET', `/api/auth/reset/${enc(token)}`),
  setPassword: (token: string, password: string) => request<{ ok: true; email: string }>('POST', '/api/auth/reset', { token, password }),
  invitation: (token: string) => request<InvitationView>('GET', `/api/invitations/${enc(token)}`),
  /** sso: the account was made without a password; the person signs in at the organization's provider next. */
  accept: (token: string, account?: { name: string; password?: string }) =>
    request<{ ok: true; sso?: true } | SecondStep>('POST', `/api/invitations/${enc(token)}/accept`, account ?? {}),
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

