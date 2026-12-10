import { randomUUID } from 'node:crypto';
import type { BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { Db } from '../db.js';
import { UserError } from '../errors.js';
import { reservedHost } from '../outbound.js';
import { metrics } from '../metrics.js';
import type { AiRole } from '../shared/ai.js';

/**
 * The assistant's prices, checks and spending. Each organization brings its
 * own keys and models (src/ai/registry.ts) and sets how much each team may
 * spend per month.
 */

/**
 * The Claude models the platform offers. `fallbacks`: the API may answer a
 * declined request with another model. `updates`: it writes short progress
 * notes between tool calls, shown while it works.
 */
export const AI_MODELS = {
  'claude-opus-5-5': { label: 'Claude Opus 5.5', fallbacks: true, updates: true },
  'claude-sonnet-5-5': { label: 'Claude Sonnet 5.5', fallbacks: true, updates: true },
  'claude-haiku-5-5': { label: 'Claude Haiku 5.5', fallbacks: false, updates: false },
  'claude-fable-5-2': { label: 'Claude Fable 5.2', fallbacks: true, updates: true },
} as const;
export type AiModel = keyof typeof AI_MODELS;
export const DEFAULT_MODEL: AiModel = 'claude-opus-5-5';

/**
 * Where the assistant's model runs: Claude through Anthropic's API, or any
 * model behind an OpenAI-compatible API (OpenAI, Google Gemini, Mistral,
 * DeepSeek, OpenRouter, a local server such as Ollama), named by its address.
 */
export type AiProvider = 'anthropic' | 'openai';
export const AI_PROVIDERS: readonly AiProvider[] = ['anthropic', 'openai'];

/** What a model of another provider costs, in US dollars per million tokens; the organization says it. */
export interface ModelPrice {
  input: number;
  output: number;
}

/** A model name as the other provider writes it: gpt-…, gemini-…, mistral-large-latest, llama3.3:70b, org/model… */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;

export function checkModelName(value: string): string {
  const model = value.trim();
  if (!MODEL_NAME.test(model)) throw new UserError('Enter the name of the model as the provider writes it, for example gpt-5.1 or llama3.3.', 'invalid', 'ai.model_name', { p1: model });
  return model;
}
export const DEFAULT_TEAM_LIMIT_USD = 50;
export const MAX_LIMIT_USD = 100_000;

/** US dollars per million tokens. Cache writes cost 1.25 × input for 5 minutes and 2 × input for an hour. */
interface Rates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}
/** Some models cost more per token once a request's prompt passes a size. */
interface Price extends Rates {
  over?: Rates & { promptTokens: number };
}
const PRICES: Record<string, Price> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite5m: 2.5, cacheWrite1h: 4 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite5m: 10, cacheWrite1h: 16 },
  // Its cache prices are not published with the others: reads are counted at the input price, to err safe.
  'claude-haiku-5-5': {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.1,
    cacheWrite5m: 0.125,
    cacheWrite1h: 0.2,
    over: { promptTokens: 100_000, input: 0.5, output: 2.5, cacheRead: 0.5, cacheWrite5m: 0.625, cacheWrite1h: 1 },
  },
  // Models a declined request may fall back to.
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite5m: 2.5, cacheWrite1h: 4 },
};
/** Unknown models are counted at the highest known price, so the limit errs on the safe side. */
const FALLBACK_PRICE: Price = { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 };

export interface UsageCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  usd: number;
}

interface TokenCounts {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number } | null;
}

function priced(model: string, u: TokenCounts, own?: ModelPrice): UsageCost {
  // Another provider's model, at the prices the organization gave (its cached input at the input price, to err safe).
  const base: Price = own ? { input: own.input, output: own.output, cacheRead: own.input, cacheWrite5m: own.input, cacheWrite1h: own.input } : (PRICES[model] ?? FALLBACK_PRICE);
  const input = u.input_tokens ?? 0;
  const output = u.output_tokens ?? 0;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  // The whole prompt of the request decides the tier: new input, cached and newly cached.
  const p: Rates = base.over && input + cacheRead + cacheWrite > base.over.promptTokens ? base.over : base;
  // Writes the API does not break down by duration are counted as hour-long ones, the dearer kind.
  const write5m = Math.min(u.cache_creation?.ephemeral_5m_input_tokens ?? 0, cacheWrite);
  const write1h = cacheWrite - write5m;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    usd: (input * p.input + output * p.output + cacheRead * p.cacheRead + write5m * p.cacheWrite5m + write1h * p.cacheWrite1h) / 1_000_000,
  };
}

/**
 * What one response cost. When the API reports each model attempt (for
 * example a declined request answered by a fallback model), each attempt is
 * priced at its own model's rates.
 */
export function costOf(usage: BetaUsage, model: string, own?: ModelPrice): UsageCost {
  const parts = usage.iterations?.length ? usage.iterations : null;
  if (!parts || own) return priced(model, usage, own);
  const total: UsageCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 };
  for (const it of parts) {
    if (!('input_tokens' in it)) continue;
    const m = 'model' in it && typeof it.model === 'string' && it.model ? it.model : model;
    const c = priced(m, it as TokenCounts);
    total.input += c.input;
    total.output += c.output;
    total.cacheRead += c.cacheRead;
    total.cacheWrite += c.cacheWrite;
    total.usd += c.usd;
  }
  return total;
}

// ---------------------------------------------------------------- checks

/** The Claude models to choose from. */
export const MODEL_LIST = (Object.keys(AI_MODELS) as AiModel[]).map((id) => ({ id, label: AI_MODELS[id].label }));

/**
 * The id as a model the platform offers, or null when it offers no such
 * model (any more). Nothing is put in its place: a dearer or different model
 * is the organization's choice, never a silent default.
 */
export function offeredModel(value: string | null | undefined): AiModel | null {
  return value && Object.hasOwn(AI_MODELS, value) ? (value as AiModel) : null;
}

/** For people using the assistant: the organization's model is gone until an admin chooses another one. */
export function retiredModelError(model: string): UserError {
  return new UserError(
    `The assistant's model (${model}) is no longer offered. An organization admin needs to choose another one in Settings.`,
    'invalid',
    'ai.model_retired',
    { p1: model },
  );
}

/** For the admin saving the settings: the stored model is gone, so one must be chosen. */
export const chooseModel = (model: string) =>
  new UserError(`The model "${model}" is no longer offered. Choose another one.`, 'invalid', 'ai.choose_model', { p1: model });

export function checkProvider(value: unknown): AiProvider {
  if (AI_PROVIDERS.includes(value as AiProvider)) return value as AiProvider;
  throw new UserError(`Unknown provider "${String(value)}".`, 'invalid', 'ai.bad_provider', { p1: String(value) });
}

/** A Claude model the platform offers. */
export function checkClaudeModel(model: string, stored?: string): AiModel {
  const offered = offeredModel(model);
  if (offered) return offered;
  // The model it had is gone (the form sends it back as it was): it has to choose again, whatever else changes.
  if (model === stored) throw chooseModel(model);
  throw new UserError(`Unknown model "${model}".`, 'invalid', 'ai.bad_model', { p1: model });
}

export function checkLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_LIMIT_USD) {
    throw new UserError(`The monthly limit must be a number of dollars between 0 and ${MAX_LIMIT_USD}.`, 'invalid', 'ai.bad_limit', { max: MAX_LIMIT_USD });
  }
  return Math.round(value * 100) / 100;
}

export function keyHint(key: string): string {
  return key ? `…${key.slice(-4)}` : '';
}

/** Checks the shape of a key before it is stored. Whether it works is checked with the API. */
export function checkKeyShape(key: string, provider: AiProvider = 'anthropic'): string {
  const k = key.trim();
  // Other providers' keys vary more (a local server may take any word).
  const min = provider === 'anthropic' ? 20 : 1;
  if (k.length < min || k.length > 400 || /\s/.test(k)) throw new UserError('That does not look like an API key.', 'invalid', 'ai.bad_key');
  return k;
}

/**
 * The address of an OpenAI-compatible API: http or https, without a user or
 * password in it, and never a link-local address (cloud metadata services).
 * Local servers (http://localhost:11434/v1) are fine: the organization's
 * admins choose it.
 */
export function checkBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new UserError(`Invalid address: ${value}. Example: https://api.openai.com/v1`, 'invalid', 'ai.bad_base_url', { p1: value });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UserError('The address must start with http:// or https://.', 'invalid', 'ai.bad_base_url', { p1: value });
  if (url.username || url.password) throw new UserError('Do not put a user or password inside the address.', 'invalid', 'ai.bad_base_url', { p1: value });
  if (reservedHost(url.hostname)) {
    throw new UserError('That address is reserved for the machine itself, not for a model API.', 'invalid', 'ai.bad_base_url', { p1: value });
  }
  return url.toString().replace(/\/+$/, '');
}

function checkPrice(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10_000) {
    throw new UserError(`The ${name} price must be a number of dollars per million tokens between 0 and 10,000.`, 'invalid', 'ai.bad_price', { p1: name });
  }
  return value;
}

/**
 * The prices of another provider's model. Without them a team's budget in
 * dollars would count a guess: both are asked for, and 0 is a price.
 */
export function checkPrices(input: unknown, output: unknown): ModelPrice {
  const none = (v: unknown) => v === null || v === undefined || v === '';
  if (none(input) !== none(output)) throw new UserError('Give both prices, for input and output tokens, or neither.', 'invalid', 'ai.prices_both');
  if (none(input)) {
    throw new UserError(
      "Give the model's prices for input and output tokens, in US$ per million. Write 0 for a model that costs nothing, such as one on your own server.",
      'invalid',
      'ai.prices_required',
    );
  }
  return { input: checkPrice(input, 'input'), output: checkPrice(output, 'output') };
}

/** A team's own monthly limit; null follows the organization's. */
export async function setTeamAiLimit(db: Db, teamId: string, limit: unknown): Promise<void> {
  const value = limit === null ? null : checkLimit(limit);
  await db.query('UPDATE teams SET ai_monthly_limit_usd = $2 WHERE id = $1', [teamId, value]);
}

/** What the assistant needs to call a model. Server side only. */
export interface AiCredentials {
  provider: AiProvider;
  apiKey: string;
  model: string;
  /** The API's address, for another provider's model. */
  baseUrl?: string;
  /** Another provider's prices, when the organization gave them. */
  price?: ModelPrice;
}

// ---------------------------------------------------------------- usage

/** First instant of the current month in the installation's time zone ($2). */
const MONTH_START = `(date_trunc('month', now() AT TIME ZONE $2) AT TIME ZONE $2)`;

export interface TeamUsage {
  /** The organization has set up a model. */
  enabled: boolean;
  /** The organization's building model is no longer offered: the assistant answers nothing until an admin chooses another one. */
  model_retired: boolean;
  used_usd: number;
  limit_usd: number;
  /** True when the team follows the organization's limit. */
  default_limit: boolean;
}

export async function teamUsage(db: Db, input: { teamId: string; timeZone: string }): Promise<TeamUsage> {
  const rows = await db.query<{ used: number | null; own: number | null; org: number | null; model: string | null; provider: string | null }>(
    `SELECT (SELECT sum(cost_usd) FROM ai_usage WHERE team_id = t.id AND created_at >= ${MONTH_START}) AS used,
            t.ai_monthly_limit_usd AS own, a.team_monthly_limit_usd AS org, m.model, p.kind AS provider
       FROM teams t LEFT JOIN organization_ai a ON a.organization_id = t.organization_id
       LEFT JOIN ai_model_roles r ON r.organization_id = t.organization_id AND r.role = 'build'
       LEFT JOIN ai_models m ON m.id = r.model_id
       LEFT JOIN ai_providers p ON p.id = m.provider_id
      WHERE t.id = $1`,
    [input.teamId, input.timeZone],
  );
  const r = rows[0];
  const own = r?.own ?? null;
  return {
    enabled: Boolean(r?.model),
    // Another provider's models are named by the organization: the platform has no list of them to retire.
    model_retired: Boolean(r?.model) && r?.provider !== 'openai' && !offeredModel(r?.model),
    used_usd: Number(r?.used ?? 0),
    limit_usd: own ?? r?.org ?? DEFAULT_TEAM_LIMIT_USD,
    default_limit: own === null,
  };
}

/** Spending this month of every team of an organization. */
export async function organizationUsage(db: Db, input: { organizationId: string; timeZone: string }) {
  const rows = await db.query<{ slug: string; name: string; used: number | null; own: number | null }>(
    `SELECT t.slug, t.name, t.ai_monthly_limit_usd AS own,
            (SELECT sum(cost_usd) FROM ai_usage u WHERE u.team_id = t.id AND u.created_at >= ${MONTH_START}) AS used
       FROM teams t WHERE t.organization_id = $1 ORDER BY t.name`,
    [input.organizationId, input.timeZone],
  );
  return rows.map((r) => ({ team: r.slug, name: r.name, used_usd: Number(r.used ?? 0), limit_usd: r.own }));
}

export async function recordUsage(
  db: Db,
  input: {
    organizationId: string;
    teamId: string;
    userId: string;
    conversationId: string | null;
    model: string;
    cost: UsageCost;
    provider?: AiProvider | undefined;
    /** The task it was for. */
    purpose?: AiRole | undefined;
  },
): Promise<void> {
  metrics.aiCalls.inc({ model: input.model.slice(0, 80) });
  metrics.aiTokens.inc({ kind: 'input' }, input.cost.input);
  metrics.aiTokens.inc({ kind: 'output' }, input.cost.output);
  metrics.aiTokens.inc({ kind: 'cache_read' }, input.cost.cacheRead);
  metrics.aiTokens.inc({ kind: 'cache_write' }, input.cost.cacheWrite);
  metrics.aiCost.inc({}, input.cost.usd);
  await db.query(
    `INSERT INTO ai_usage (id, organization_id, team_id, user_id, conversation_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, provider, purpose)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      randomUUID(),
      input.organizationId,
      input.teamId,
      input.userId,
      input.conversationId,
      input.model,
      input.cost.input,
      input.cost.output,
      input.cost.cacheRead,
      input.cost.cacheWrite,
      input.cost.usd,
      input.provider ?? null,
      input.purpose ?? null,
    ],
  );
}
