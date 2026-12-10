/**
 * The HTTP API's contract (see access.ts): the person signed in, and what the
 * installation's plugins add that every page may offer.
 */

import type { Language } from '../languages.js';
import type { Role } from './access.js';

/** A plugin's texts in other languages: by language code, then by field. */
export type PluginTexts<K extends string> = Partial<Record<string, Partial<Record<K, string>>>>;

/** A format a plugin adds to download data in, besides CSV. */
export interface DataFormat {
  id: string;
  title: string;
  extension: string;
  /** Its title in other languages. */
  texts?: PluginTexts<'title'>;
}

/** A kind of database a plugin adds, for the connection form. */
export interface PluginConnectionKind {
  kind: string;
  title: string;
  description: string;
  schemes: string[];
  example: string;
  credentials: boolean;
  /** The port of its addresses, when it reaches a server over the network: a database agent can reach it then. */
  port?: number;
  /** Its title and description in other languages. */
  texts?: PluginTexts<'title' | 'description'>;
}

/** Who is signed in (GET /api/me): their teams, what they administer, and what the installation offers. */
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
  /** Notifications in the bell not read yet, of every team. */
  unread_notifications?: number;
}

/** What is left before a team can make its first dashboard (GET /api/getting-started), and who can do each step. */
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
