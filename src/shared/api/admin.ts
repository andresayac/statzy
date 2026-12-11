/**
 * The HTTP API's contract (see access.ts): the assistant's providers, the
 * team's channels and extracts, and imported files.
 */

export const AI_PROVIDERS = ['anthropic', 'openai'] as const;
/**
 * Where the assistant's model runs: Claude through Anthropic's API, or any
 * model behind an OpenAI-compatible API (OpenAI, Google Gemini, Mistral,
 * DeepSeek, OpenRouter, a local server such as Ollama), named by its address.
 */
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const CHANNEL_KINDS = ['slack', 'teams', 'webhook'] as const;
/** Where a channel posts: a Slack incoming webhook, a Microsoft Teams Workflows webhook, or a signed JSON post. */
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

/** A team's channel outside the platform, and how it last went. */
export interface TeamChannel {
  id: string;
  name: string;
  kind: ChannelKind;
  /** Where it posts, its host only: the address itself is a secret. */
  host: string;
  created_by: string | null;
  last_ok_at: string | null;
  last_error: string | null;
}

/** append: each run's rows added with its time (a history); replace: the table is the last run (a copy). */
export type ExtractMode = 'append' | 'replace' | 'incremental';

/** A file the team imported as a table. */
export interface ImportedTable {
  name: string;
  file_name: string;
  rows: number;
  columns: { name: string; type: string }[];
  imported_by: string | null;
  imported_at: string;
  /** The address it is read from again on a schedule, when it was imported from one (GET /api/files only). */
  source?: FileSourceView | null;
}

/** What Files shows of a table's address: its host, never the address itself, which can hold a key. */
export interface FileSourceView {
  host: string;
  every_minutes: number;
  /** Not read again until someone resumes it (or the person who set it can no longer import files). */
  paused: boolean;
  next_refresh_at: string | null;
  last_refresh_at: string | null;
  status: 'ok' | 'failed' | null;
  /** Why the last refresh failed: in English, and its code and values for the reader's language. */
  error: string | null;
  error_code: string | null;
  error_params: Record<string, string | number> | null;
  set_by: string | null;
}

/** Values of a column the import could not read as its type: left empty. The code and its params make the sentence. */
export interface ImportWarning {
  column: string;
  count: number;
  example: string;
  message: string;
  code: string;
  params: Record<string, string | number>;
}

/** Where an organization sends its activity log, and how far the receiver got. */
export interface AuditSinkStatus {
  host: string;
  created_at: string;
  last_ok_at: string | null;
  last_error: string | null;
  /** Entries the receiver has not taken yet. */
  waiting: number;
}
