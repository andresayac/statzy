/**
 * The HTTP API's contract, written once (API-2): what the server sends and the
 * web app reads, as types (and the lists some are made of). The server's
 * modules re-export them under the names they always had; web/src/api does
 * the same, so a field renamed on one side fails the type check of the other.
 * Where the server keeps a richer type of its own (a Zod schema, a database
 * row), test/wire-contract.test.ts checks it still fits the one here.
 *
 * This module: who may do what, and how people sign in.
 */

/** A member's role in a team. */
export type Role = 'lead' | 'editor' | 'viewer';

/** Who a published dashboard is for: its owner, its area's members (and the team's leads), or the whole team. */
export type Visibility = 'private' | 'area' | 'team';

export const TEAM_SHARE_MODES = ['data', 'template'] as const;
/** How a dashboard is shared with another team: with its data (read-only, as whoever shared it) or as a template. */
export type TeamShareMode = (typeof TEAM_SHARE_MODES)[number];

/** An organization's identity provider: OpenID Connect or SAML. */
export type SsoProtocol = 'oidc' | 'saml';

/** A rule of single sign-on: people in this group of the provider ("*": everyone who signs in) are in this team with this role. */
export interface SsoRule {
  group: string;
  team: string;
  role: Role;
}

/** The installation as a SAML service provider: what an organization admin gives their provider. */
export interface ServiceProvider {
  entity_id: string;
  acs_url: string;
  metadata_url: string;
}

/** How long an organization's people stay signed in: hours a session may go unused, and days a personal token may last (null: no limit). */
export interface SessionLimits {
  idle_hours: number;
  token_max_days: number | null;
}

/** A person's open session, as they see it: its browser and system ("Chrome · Windows", or empty), address, start and last use. */
export interface OpenSession {
  id: string;
  current: boolean;
  device: string;
  address: string | null;
  created_at: string;
  last_seen_at: string;
}

/** How long an organization keeps what its people asked and did, in days; null: as long as it exists. */
export interface Retention {
  conversations: number | null;
  query_log: number;
  activity: number | null;
}
