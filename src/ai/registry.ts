import { randomUUID } from 'node:crypto';
import type { SecretBox } from '../crypto.js';
import type { Db } from '../db.js';
import { UserError } from '../errors.js';
import { AI_ROLES, isAiRole, isServerKind, type AiRole, type ProbeCheck, type ServerKind } from '../shared/ai.js';
import {
  AI_MODELS,
  DEFAULT_MODEL,
  DEFAULT_TEAM_LIMIT_USD,
  MODEL_LIST,
  checkBaseUrl,
  checkClaudeModel,
  checkKeyShape,
  checkLimit,
  checkModelName,
  checkPrices,
  checkProvider,
  keyHint,
  offeredModel,
  retiredModelError,
  type AiCredentials,
  type AiModel,
  type AiProvider,
  type ModelPrice,
} from './settings.js';
import type { ModelChoice } from '../shared/api/chat.js';
export type { ModelChoice } from '../shared/api/chat.js';

/**
 * Where an organization's models run and which model does what. An
 * organization has providers (Anthropic's API, or an OpenAI-compatible one at
 * an address), each with its own key, stored sealed; each provider has
 * models; each task (build, plan, analysis, scheduled, vision) is done by one
 * of them; and the models it offers may be chosen for a conversation, by
 * every team or by those whose list names them.
 *
 * The settings page's one form edits the main model, the one that builds:
 * with a single model, as before, it does every task.
 */

interface ProviderRow {
  id: string;
  name: string;
  kind: AiProvider;
  server: ServerKind;
  base_url: string | null;
  api_key_sealed: string;
  key_hint: string;
  updated_at: string | Date;
}

interface ModelRow {
  id: string;
  provider_id: string;
  model: string;
  label: string;
  price_input: number | null;
  price_output: number | null;
  offered: boolean;
  max_output_tokens: number | null;
  probe: ProbeCheck[] | null;
  probed_at: string | Date | null;
}

/** A model with its provider. */
interface Joined extends ModelRow {
  provider_name: string;
  kind: AiProvider;
  server: ServerKind;
  base_url: string | null;
  api_key_sealed: string;
  key_hint: string;
  provider_updated_at: string | Date;
}

const JOINED = `SELECT m.id, m.provider_id, m.model, m.label, m.price_input, m.price_output, m.offered, m.max_output_tokens, m.probe, m.probed_at,
       p.name AS provider_name, p.kind, p.server, p.base_url, p.api_key_sealed, p.key_hint, p.updated_at AS provider_updated_at
  FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id`;

const MAX_NAME = 60;
const MAX_LABEL = 80;

const notFound = () => new UserError('There is no such provider or model in this organization.', 'not_found', 'ai.not_found');
const inUse = () =>
  new UserError('A task uses this model. Choose another model for that task first.', 'invalid', 'ai.model_in_use');

/** A Claude model the platform no longer offers. Another provider's models are the organization's to name: never retired. */
const isRetired = (r: { kind: AiProvider; model: string }) => r.kind === 'anthropic' && !offeredModel(r.model);

/** The name people see: the one the admin gave, Claude's own, or the model as the provider writes it. */
export function labelOf(r: { label: string; model: string; kind: AiProvider }): string {
  if (r.label) return r.label;
  const claude = r.kind === 'anthropic' ? offeredModel(r.model) : null;
  return claude ? AI_MODELS[claude].label : r.model;
}

const iso = (d: string | Date) => new Date(d).toISOString();

// ---------------------------------------------------------------- resolving

/** A model to call, with what is needed to call it. Server side only. */
export interface ResolvedModel extends AiCredentials {
  /** Its row in ai_models. */
  modelId: string;
  label: string;
}

function resolved(box: SecretBox, r: Joined): ResolvedModel {
  if (isRetired(r)) throw retiredModelError(r.model);
  const base = { modelId: r.id, label: labelOf(r), apiKey: box.open(r.api_key_sealed), model: r.model };
  if (r.kind === 'openai') {
    return {
      ...base,
      provider: 'openai',
      baseUrl: r.base_url ?? '',
      server: r.server,
      ...(r.max_output_tokens ? { maxOutputTokens: r.max_output_tokens } : {}),
      ...(r.price_input !== null && r.price_output !== null ? { price: { input: r.price_input, output: r.price_output } } : {}),
    };
  }
  return { ...base, provider: 'anthropic' };
}

async function roleModel(db: Db, organizationId: string, role: AiRole): Promise<Joined | undefined> {
  const rows = await db.query<Joined>(`${JOINED} JOIN ai_model_roles r ON r.model_id = m.id WHERE r.organization_id = $1 AND r.role = $2`, [organizationId, role]);
  return rows[0];
}

/** The models people of a team may choose: offered, still usable, and on the team's list when it has one. */
async function choosable(db: Db, organizationId: string, teamId: string | undefined): Promise<Joined[]> {
  const rows = await db.query<Joined>(
    `${JOINED}
      WHERE p.organization_id = $1 AND m.offered
        AND ($2::uuid IS NULL OR NOT EXISTS (SELECT 1 FROM team_ai_models WHERE team_id = $2)
             OR m.id IN (SELECT model_id FROM team_ai_models WHERE team_id = $2))
      ORDER BY p.name, m.label, m.model`,
    [organizationId, teamId ?? null],
  );
  return rows.filter((r) => !isRetired(r));
}

/**
 * The model for one use: the one a person chose for the conversation, while
 * the team may still choose it, or else the one the organization set for the
 * task. Null when the organization has set up no model. A Claude model the
 * platform no longer offers stops the task, saying so, until an admin
 * chooses another one: nothing is put in its place.
 */
export async function resolveModel(
  db: Db,
  box: SecretBox,
  input: { organizationId: string; role: AiRole; teamId?: string | undefined; chosen?: string | null | undefined },
): Promise<ResolvedModel | null> {
  const base = await roleModel(db, input.organizationId, input.role);
  if (!base) return null;
  if (input.chosen && input.chosen !== base.id) {
    const pick = (await choosable(db, input.organizationId, input.teamId)).find((m) => m.id === input.chosen);
    if (pick) return resolved(box, pick);
  }
  return resolved(box, base);
}

/** The main model (the one that builds), or null when the organization has none. */
export function aiCredentials(db: Db, box: SecretBox, organizationId: string): Promise<ResolvedModel | null> {
  return resolveModel(db, box, { organizationId, role: 'build' });
}

/**
 * What a team's people may choose for a conversation, and the model each task
 * uses when nobody chooses. The picker shows only with more than one choice.
 */
export async function modelChoices(db: Db, input: { organizationId: string; teamId: string }): Promise<{ models: ModelChoice[]; defaults: Partial<Record<AiRole, ModelChoice>> }> {
  const choice = (r: Joined): ModelChoice => ({ id: r.id, label: labelOf(r), provider: r.provider_name });
  const defaults: Partial<Record<AiRole, ModelChoice>> = {};
  const rows = await db.query<Joined & { role: AiRole }>(`${JOINED.replace('SELECT ', 'SELECT r.role, ')} JOIN ai_model_roles r ON r.model_id = m.id WHERE r.organization_id = $1`, [
    input.organizationId,
  ]);
  for (const r of rows) if (!isRetired(r)) defaults[r.role] = choice(r);
  return { models: (await choosable(db, input.organizationId, input.teamId)).map(choice), defaults };
}

/** A model the team may choose for a conversation, or a refusal. */
export async function checkChoice(db: Db, input: { organizationId: string; teamId: string; modelId: unknown }): Promise<string> {
  const id = typeof input.modelId === 'string' ? input.modelId : '';
  if (!(await choosable(db, input.organizationId, input.teamId)).some((m) => m.id === id)) {
    throw new UserError('That model is not offered to this team.', 'invalid', 'ai.model_not_offered');
  }
  return id;
}

// ---------------------------------------------------------------- the admin's view

export interface ModelView {
  id: string;
  model: string;
  label: string;
  /** What people see: the label, Claude's name, or the model. */
  name: string;
  price_input: number | null;
  price_output: number | null;
  offered: boolean;
  retired: boolean;
  max_output_tokens: number | null;
  /** The last test of the model, and when it ran. */
  probe: ProbeCheck[] | null;
  probed_at: string | null;
}

export interface ProviderView {
  id: string;
  name: string;
  kind: AiProvider;
  /** What an OpenAI-compatible server takes. */
  server: ServerKind;
  base_url: string | null;
  key_hint: string | null;
  updated_at: string;
  models: ModelView[];
}

export interface AiSettingsView {
  configured: boolean;
  key_hint: string | null;
  provider: AiProvider;
  /** The API's address, for a model of another provider. */
  base_url: string | null;
  /** The main model, as stored: it may be one the platform no longer offers. */
  model: string;
  /** The platform no longer offers that model: the assistant stops until an admin chooses another one. */
  model_retired: boolean;
  /** Prices of another provider's model, in US dollars per million tokens. */
  price_input: number | null;
  price_output: number | null;
  team_monthly_limit_usd: number;
  updated_at: string | null;
  /** The Claude models to choose from. */
  models: { id: AiModel; label: string }[];
  providers: ProviderView[];
  /** The model of each task. */
  roles: Record<AiRole, string | null>;
  /** The teams that may choose only some of the offered models, by slug. */
  team_models: Record<string, string[]>;
}

export async function readAiSettings(db: Db, organizationId: string): Promise<AiSettingsView> {
  const [main, settings, providers, models, roles, teams] = await Promise.all([
    roleModel(db, organizationId, 'build'),
    db.query<{ team_monthly_limit_usd: number }>('SELECT team_monthly_limit_usd FROM organization_ai WHERE organization_id = $1', [organizationId]),
    db.query<ProviderRow>('SELECT * FROM ai_providers WHERE organization_id = $1 ORDER BY created_at, name', [organizationId]),
    db.query<ModelRow & { kind: AiProvider }>(
      `SELECT m.*, p.kind FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id WHERE p.organization_id = $1 ORDER BY m.created_at, m.model`,
      [organizationId],
    ),
    db.query<{ role: AiRole; model_id: string }>('SELECT role, model_id FROM ai_model_roles WHERE organization_id = $1', [organizationId]),
    db.query<{ slug: string; model_id: string }>(
      'SELECT t.slug, a.model_id FROM team_ai_models a JOIN teams t ON t.id = a.team_id WHERE t.organization_id = $1 ORDER BY t.slug',
      [organizationId],
    ),
  ]);
  const roleMap = Object.fromEntries(AI_ROLES.map((r) => [r, roles.find((x) => x.role === r)?.model_id ?? null])) as Record<AiRole, string | null>;
  const teamModels: Record<string, string[]> = {};
  for (const t of teams) (teamModels[t.slug] ??= []).push(t.model_id);
  return {
    configured: Boolean(main),
    key_hint: main?.key_hint || null,
    provider: main?.kind ?? 'anthropic',
    base_url: main?.base_url ?? null,
    model: main?.model ?? DEFAULT_MODEL,
    model_retired: main ? isRetired(main) : false,
    price_input: main?.price_input ?? null,
    price_output: main?.price_output ?? null,
    team_monthly_limit_usd: settings[0]?.team_monthly_limit_usd ?? DEFAULT_TEAM_LIMIT_USD,
    updated_at: main ? iso(main.provider_updated_at) : null,
    models: MODEL_LIST,
    providers: providers.map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      server: p.server,
      base_url: p.base_url,
      key_hint: p.key_hint || null,
      updated_at: iso(p.updated_at),
      models: models
        .filter((m) => m.provider_id === p.id)
        .map((m) => ({
          id: m.id,
          model: m.model,
          label: m.label,
          name: labelOf(m),
          price_input: m.price_input,
          price_output: m.price_output,
          offered: m.offered,
          retired: isRetired(m),
          max_output_tokens: m.max_output_tokens,
          probe: m.probe,
          probed_at: m.probed_at ? iso(m.probed_at) : null,
        })),
    })),
    roles: roleMap,
    team_models: teamModels,
  };
}

// ---------------------------------------------------------------- the main model

async function insertProvider(
  db: Db,
  input: { organizationId: string; kind: AiProvider; name?: string | undefined; baseUrl: string | null; sealed: string; hint: string; server?: ServerKind },
): Promise<string> {
  const taken = new Set((await db.query<{ name: string }>('SELECT name FROM ai_providers WHERE organization_id = $1', [input.organizationId])).map((r) => r.name));
  let name = input.name;
  if (name !== undefined) {
    if (taken.has(name)) throw new UserError(`There is already a provider named "${name}".`, 'invalid', 'ai.provider_exists', { p1: name });
  } else {
    // Named after where it runs: Anthropic, or the address's host.
    const base = input.kind === 'anthropic' ? 'Anthropic' : input.baseUrl ? new URL(input.baseUrl).host : 'OpenAI-compatible';
    name = base;
    for (let n = 2; taken.has(name); n += 1) name = `${base} ${n}`;
  }
  const id = randomUUID();
  await db.query(
    `INSERT INTO ai_providers (id, organization_id, name, kind, base_url, api_key_sealed, key_hint, server) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, input.organizationId, name, input.kind, input.baseUrl, input.sealed, input.hint, input.server ?? 'standard'],
  );
  return id;
}

async function insertModel(
  db: Db,
  input: { providerId: string; model: string; label?: string; price: ModelPrice | null; offered?: boolean; maxOutputTokens?: number | null },
): Promise<string> {
  const id = randomUUID();
  await db.query('INSERT INTO ai_models (id, provider_id, model, label, price_input, price_output, offered, max_output_tokens) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
    id,
    input.providerId,
    input.model,
    input.label ?? '',
    input.price?.input ?? null,
    input.price?.output ?? null,
    input.offered ?? false,
    input.maxOutputTokens ?? null,
  ]);
  return id;
}

/** A model no task uses and nobody may choose goes, and its provider with it when it has no other model. */
async function dropIfUnused(db: Db, modelId: string, providerId: string): Promise<void> {
  await db.query('DELETE FROM ai_models m WHERE m.id = $1 AND NOT m.offered AND NOT EXISTS (SELECT 1 FROM ai_model_roles r WHERE r.model_id = m.id)', [modelId]);
  await db.query('DELETE FROM ai_providers p WHERE p.id = $1 AND NOT EXISTS (SELECT 1 FROM ai_models m WHERE m.provider_id = p.id)', [providerId]);
}

/**
 * Saves the main model: the one that builds, and, while the organization has
 * one model, every task. The first save sets up a provider and a model that
 * does every task. Changing provider moves the tasks that used the old model
 * to a new provider's model; a key is only replaced when a new one is given.
 */
export async function saveAiSettings(
  db: Db,
  box: SecretBox,
  input: {
    organizationId: string;
    userId: string;
    apiKey?: string | undefined;
    model?: string | undefined;
    teamMonthlyLimitUsd?: unknown;
    provider?: unknown;
    baseUrl?: string | undefined;
    priceInput?: unknown;
    priceOutput?: unknown;
  },
): Promise<AiSettingsView> {
  const main = await roleModel(db, input.organizationId, 'build');
  const provider = input.provider === undefined ? (main?.kind ?? 'anthropic') : checkProvider(input.provider);
  const switched = Boolean(main) && main!.kind !== provider;
  const fresh = !main || switched;
  const key = input.apiKey?.trim() ? checkKeyShape(input.apiKey, provider) : undefined;
  // A key belongs to its provider: changing provider needs the new one's (a local server may need none), unless
  // the organization still has that provider, whose key is kept.
  if (fresh && !key && provider === 'anthropic') {
    const kept = main
      ? await db.query("SELECT 1 FROM ai_providers WHERE organization_id = $1 AND kind = 'anthropic' AND base_url IS NULL AND key_hint <> ''", [input.organizationId])
      : [];
    if (!kept.length) throw new UserError('Enter the API key.', 'invalid', 'ai.key_required');
  }
  let model: string;
  let baseUrl: string | null = null;
  let price: ModelPrice | null = null;
  if (provider === 'anthropic') {
    model = checkClaudeModel(input.model ?? (fresh ? DEFAULT_MODEL : main!.model), fresh ? undefined : main!.model);
  } else {
    const rawUrl = input.baseUrl ?? (fresh ? undefined : (main!.base_url ?? undefined));
    if (!rawUrl?.trim()) throw new UserError('Enter the address of the API, for example https://api.openai.com/v1.', 'invalid', 'ai.base_url_required');
    baseUrl = checkBaseUrl(rawUrl);
    model = checkModelName(input.model ?? (fresh ? '' : main!.model));
    price = checkPrices(
      input.priceInput === undefined ? (fresh ? null : main!.price_input) : input.priceInput,
      input.priceOutput === undefined ? (fresh ? null : main!.price_output) : input.priceOutput,
    );
  }
  const current = await db.query<{ team_monthly_limit_usd: number }>('SELECT team_monthly_limit_usd FROM organization_ai WHERE organization_id = $1', [input.organizationId]);
  const limit = input.teamMonthlyLimitUsd === undefined ? (current[0]?.team_monthly_limit_usd ?? DEFAULT_TEAM_LIMIT_USD) : checkLimit(input.teamMonthlyLimitUsd);
  const org = input.organizationId;
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO organization_ai (organization_id, team_monthly_limit_usd, updated_by, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (organization_id) DO UPDATE SET team_monthly_limit_usd = $2, updated_by = $3, updated_at = now()`,
      [org, limit, input.userId],
    );
    if (fresh) {
      // A provider of that kind it already has (at that address, for an OpenAI-compatible one) takes the model; its key is replaced when one is given.
      const same = main
        ? await tx.query<{ id: string }>(
            'SELECT id FROM ai_providers WHERE organization_id = $1 AND kind = $2 AND base_url IS NOT DISTINCT FROM $3 ORDER BY created_at LIMIT 1',
            [org, provider, baseUrl],
          )
        : [];
      let providerId = same[0]?.id;
      if (providerId && key) {
        await tx.query('UPDATE ai_providers SET api_key_sealed = $2, key_hint = $3, updated_at = now() WHERE id = $1', [providerId, box.seal(key), keyHint(key)]);
      }
      providerId ??= await insertProvider(tx, { organizationId: org, kind: provider, baseUrl, sealed: box.seal(key ?? ''), hint: key ? keyHint(key) : '' });
      const had = await tx.query<{ id: string }>('SELECT id FROM ai_models WHERE provider_id = $1 AND model = $2', [providerId, model]);
      // Prices given with it are its prices; Claude's come from the platform.
      if (had[0] && price) await tx.query('UPDATE ai_models SET price_input = $2, price_output = $3 WHERE id = $1', [had[0].id, price.input, price.output]);
      const modelId = had[0]?.id ?? (await insertModel(tx, { providerId, model, price }));
      if (!main) {
        for (const role of AI_ROLES) await tx.query('INSERT INTO ai_model_roles (organization_id, role, model_id) VALUES ($1, $2, $3)', [org, role, modelId]);
      } else {
        await tx.query('UPDATE ai_model_roles SET model_id = $3 WHERE organization_id = $1 AND model_id = $2', [org, main.id, modelId]);
        await dropIfUnused(tx, main.id, main.provider_id);
      }
      return;
    }
    if (key || baseUrl !== main!.base_url) {
      await tx.query('UPDATE ai_providers SET api_key_sealed = COALESCE($2, api_key_sealed), key_hint = COALESCE($3, key_hint), base_url = $4, updated_at = now() WHERE id = $1', [
        main!.provider_id,
        key ? box.seal(key) : null,
        key ? keyHint(key) : null,
        baseUrl,
      ]);
    }
    let target = main!.id;
    /** The tasks went to a model the provider already had, with prices of its own. */
    let moved = false;
    if (model !== main!.model) {
      const same = await tx.query<{ id: string }>('SELECT id FROM ai_models WHERE provider_id = $1 AND model = $2', [main!.provider_id, model]);
      if (same[0] || main!.offered) {
        // The provider already has that model, or people may choose the old one: the tasks move to the new one.
        target = same[0]?.id ?? (await insertModel(tx, { providerId: main!.provider_id, model, price }));
        moved = Boolean(same[0]);
        await tx.query('UPDATE ai_model_roles SET model_id = $3 WHERE organization_id = $1 AND model_id = $2', [org, main!.id, target]);
        await dropIfUnused(tx, main!.id, main!.provider_id);
      } else {
        // Renamed in place: what its test found and the output limit were the previous model's.
        await tx.query("UPDATE ai_models SET model = $2, label = '', probe = NULL, probed_at = NULL, max_output_tokens = NULL WHERE id = $1", [target, model]);
      }
    }
    // The form sends back the prices it showed, the previous model's: the one moved to keeps its own unless they were changed.
    const changed = (price?.input ?? null) !== main!.price_input || (price?.output ?? null) !== main!.price_output;
    if (!moved || changed) await tx.query('UPDATE ai_models SET price_input = $2, price_output = $3 WHERE id = $1', [target, price?.input ?? null, price?.output ?? null]);
  });
  return readAiSettings(db, org);
}

/** Turns the assistant off: every provider, key and model of the organization goes. */
export async function removeAiKey(db: Db, organizationId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query('DELETE FROM ai_model_roles WHERE organization_id = $1', [organizationId]);
    await tx.query('DELETE FROM ai_providers WHERE organization_id = $1', [organizationId]);
    await tx.query('DELETE FROM organization_ai WHERE organization_id = $1', [organizationId]);
  });
}

// ---------------------------------------------------------------- more providers and models

async function providerOf(db: Db, organizationId: string, id: unknown): Promise<ProviderRow> {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  const rows = await db.query<ProviderRow>('SELECT * FROM ai_providers WHERE id = $1 AND organization_id = $2', [id, organizationId]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

async function modelOf(db: Db, organizationId: string, id: unknown): Promise<Joined> {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  const rows = await db.query<Joined>(`${JOINED} WHERE m.id = $1 AND p.organization_id = $2`, [id, organizationId]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

function checkName(value: unknown, what: 'name' | 'label'): string {
  const max = what === 'name' ? MAX_NAME : MAX_LABEL;
  const s = typeof value === 'string' ? value.trim() : '';
  if ((what === 'name' && !s) || s.length > max) {
    throw new UserError(`Give a ${what} of at most ${max} characters.`, 'invalid', what === 'name' ? 'ai.bad_provider_name' : 'ai.bad_label', { max });
  }
  return s;
}

/** A provider whose key and address were checked with its API (the caller does that, then calls this). */
export async function addProvider(
  db: Db,
  box: SecretBox,
  input: { organizationId: string; kind: unknown; name?: unknown; baseUrl?: string | undefined; apiKey?: string | undefined; server?: unknown },
): Promise<string> {
  const kind = checkProvider(input.kind);
  const server = kind === 'openai' && input.server !== undefined ? checkServer(input.server) : 'standard';
  const key = input.apiKey?.trim() ? checkKeyShape(input.apiKey, kind) : '';
  if (kind === 'anthropic' && !key) throw new UserError('Enter the API key.', 'invalid', 'ai.key_required');
  let baseUrl: string | null = null;
  if (kind === 'openai') {
    if (!input.baseUrl?.trim()) throw new UserError('Enter the address of the API, for example https://api.openai.com/v1.', 'invalid', 'ai.base_url_required');
    baseUrl = checkBaseUrl(input.baseUrl);
  }
  const name = input.name === undefined || input.name === '' ? undefined : checkName(input.name, 'name');
  return insertProvider(db, { organizationId: input.organizationId, kind, name, baseUrl, sealed: box.seal(key), hint: keyHint(key), server });
}

/** What is stored of a provider before a change, so the caller can check a new key or address with its API. */
export async function providerFor(
  db: Db,
  box: SecretBox,
  input: { organizationId: string; id: unknown },
): Promise<{ kind: AiProvider; baseUrl: string | null; apiKey: string; server: ServerKind }> {
  const p = await providerOf(db, input.organizationId, input.id);
  return { kind: p.kind, baseUrl: p.base_url, apiKey: box.open(p.api_key_sealed), server: p.server };
}

export async function updateProvider(
  db: Db,
  box: SecretBox,
  input: { organizationId: string; id: unknown; name?: unknown; baseUrl?: string | undefined; apiKey?: string | undefined; server?: unknown },
): Promise<void> {
  const p = await providerOf(db, input.organizationId, input.id);
  const server = p.kind === 'openai' && input.server !== undefined ? checkServer(input.server) : p.server;
  const key = input.apiKey?.trim() ? checkKeyShape(input.apiKey, p.kind) : undefined;
  const baseUrl = p.kind === 'openai' && input.baseUrl !== undefined ? checkBaseUrl(input.baseUrl) : p.base_url;
  const name = input.name === undefined ? p.name : checkName(input.name, 'name');
  if (name !== p.name) {
    const taken = await db.query('SELECT 1 FROM ai_providers WHERE organization_id = $1 AND name = $2', [input.organizationId, name]);
    if (taken.length) throw new UserError(`There is already a provider named "${name}".`, 'invalid', 'ai.provider_exists', { p1: name });
  }
  await db.query(
    `UPDATE ai_providers SET name = $2, base_url = $3, api_key_sealed = COALESCE($4, api_key_sealed), key_hint = COALESCE($5, key_hint), server = $6,
       updated_at = CASE WHEN $4::text IS NULL AND base_url IS NOT DISTINCT FROM $3 THEN updated_at ELSE now() END
     WHERE id = $1`,
    [p.id, name, baseUrl, key ? box.seal(key) : null, key ? keyHint(key) : null, server],
  );
}

export async function removeProvider(db: Db, input: { organizationId: string; id: unknown }): Promise<void> {
  const p = await providerOf(db, input.organizationId, input.id);
  const used = await db.query('SELECT 1 FROM ai_model_roles r JOIN ai_models m ON m.id = r.model_id WHERE m.provider_id = $1', [p.id]);
  if (used.length) throw inUse();
  await db.query('DELETE FROM ai_providers WHERE id = $1', [p.id]);
}

function checkServer(value: unknown): ServerKind {
  if (isServerKind(value)) return value;
  throw new UserError(`Unknown kind of server "${String(value)}".`, 'invalid', 'ai.bad_server', { p1: String(value) });
}

/** The most output tokens a model gives: a whole number, or null for the assistant's own limit. */
function checkMaxOutput(value: unknown): number | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 256 || value > 1_000_000) {
    throw new UserError('The most output tokens must be a whole number between 256 and 1,000,000.', 'invalid', 'ai.bad_max_output');
  }
  return value;
}

function modelPrice(kind: AiProvider, input: unknown, output: unknown): ModelPrice | null {
  // Claude's prices are the platform's to know.
  return kind === 'openai' ? checkPrices(input, output) : null;
}

export async function addModel(
  db: Db,
  input: {
    organizationId: string;
    providerId: unknown;
    model: unknown;
    label?: unknown;
    priceInput?: unknown;
    priceOutput?: unknown;
    offered?: unknown;
    maxOutputTokens?: unknown;
  },
): Promise<string> {
  const p = await providerOf(db, input.organizationId, input.providerId);
  const raw = typeof input.model === 'string' ? input.model : '';
  const model = p.kind === 'anthropic' ? checkClaudeModel(raw) : checkModelName(raw);
  const exists = await db.query('SELECT 1 FROM ai_models WHERE provider_id = $1 AND model = $2', [p.id, model]);
  if (exists.length) throw new UserError(`This provider already has the model "${model}".`, 'invalid', 'ai.model_exists', { p1: model });
  return insertModel(db, {
    providerId: p.id,
    model,
    label: input.label === undefined ? '' : checkName(input.label, 'label'),
    price: modelPrice(p.kind, input.priceInput, input.priceOutput),
    offered: input.offered === true,
    // Claude's limits are the platform's to know.
    maxOutputTokens: p.kind === 'openai' && input.maxOutputTokens !== undefined ? checkMaxOutput(input.maxOutputTokens) : null,
  });
}

export async function updateModel(
  db: Db,
  input: { organizationId: string; id: unknown; label?: unknown; priceInput?: unknown; priceOutput?: unknown; offered?: unknown; maxOutputTokens?: unknown },
): Promise<void> {
  const m = await modelOf(db, input.organizationId, input.id);
  const maxOutput = m.kind === 'openai' && input.maxOutputTokens !== undefined ? checkMaxOutput(input.maxOutputTokens) : m.max_output_tokens;
  const label = input.label === undefined ? m.label : checkName(input.label, 'label');
  const pricesGiven = input.priceInput !== undefined || input.priceOutput !== undefined;
  const price = pricesGiven
    ? modelPrice(m.kind, input.priceInput === undefined ? m.price_input : input.priceInput, input.priceOutput === undefined ? m.price_output : input.priceOutput)
    : m.price_input !== null && m.price_output !== null
      ? { input: m.price_input, output: m.price_output }
      : null;
  if (input.offered === true && isRetired(m)) throw new UserError(`The model "${m.model}" is no longer offered.`, 'invalid', 'ai.choose_model', { p1: m.model });
  const offered = input.offered === undefined ? m.offered : input.offered === true;
  await db.query('UPDATE ai_models SET label = $2, price_input = $3, price_output = $4, offered = $5, max_output_tokens = $6 WHERE id = $1', [
    m.id,
    label,
    price?.input ?? null,
    price?.output ?? null,
    offered,
    maxOutput,
  ]);
}

export async function removeModel(db: Db, input: { organizationId: string; id: unknown }): Promise<void> {
  const m = await modelOf(db, input.organizationId, input.id);
  const used = await db.query('SELECT 1 FROM ai_model_roles WHERE model_id = $1', [m.id]);
  if (used.length) throw inUse();
  await db.query('DELETE FROM ai_models WHERE id = $1', [m.id]);
}

/** Which model does each task given; the others keep theirs. An organization without a model sets them up with the main form first. */
export async function setRoles(db: Db, input: { organizationId: string; roles: unknown }): Promise<void> {
  if (!input.roles || typeof input.roles !== 'object' || Array.isArray(input.roles)) throw new UserError('Say which model does each task.', 'invalid', 'ai.bad_roles');
  const entries = Object.entries(input.roles as Record<string, unknown>);
  for (const [role] of entries) if (!isAiRole(role)) throw new UserError(`Unknown task "${role}".`, 'invalid', 'ai.bad_roles', { p1: role });
  const set = await db.query('SELECT 1 FROM ai_model_roles WHERE organization_id = $1 LIMIT 1', [input.organizationId]);
  if (!set.length) throw new UserError('The assistant is not set up for this organization.', 'invalid', 'ai.not_configured');
  const checked: [AiRole, string][] = [];
  for (const [role, id] of entries) {
    const m = await modelOf(db, input.organizationId, id);
    if (isRetired(m)) throw new UserError(`The model "${m.model}" is no longer offered. Choose another one.`, 'invalid', 'ai.choose_model', { p1: m.model });
    checked.push([role as AiRole, m.id]);
  }
  await db.transaction(async (tx) => {
    for (const [role, id] of checked) {
      await tx.query(
        `INSERT INTO ai_model_roles (organization_id, role, model_id) VALUES ($1, $2, $3)
         ON CONFLICT (organization_id, role) DO UPDATE SET model_id = $3`,
        [input.organizationId, role, id],
      );
    }
  });
}

/** The offered models a team may choose; an empty list lets it choose every one. */
export async function setTeamModels(db: Db, input: { organizationId: string; teamId: string; models: unknown }): Promise<void> {
  if (!Array.isArray(input.models)) throw new UserError('Give a list of models.', 'invalid', 'ai.bad_models');
  const ids: string[] = [];
  for (const id of new Set(input.models)) ids.push((await modelOf(db, input.organizationId, id)).id);
  await db.transaction(async (tx) => {
    await tx.query('DELETE FROM team_ai_models WHERE team_id = $1', [input.teamId]);
    for (const id of ids) await tx.query('INSERT INTO team_ai_models (team_id, model_id) VALUES ($1, $2)', [input.teamId, id]);
  });
}

/** A model of the organization with what is needed to call it, for its test. */
export async function modelToProbe(db: Db, box: SecretBox, input: { organizationId: string; id: unknown }): Promise<ResolvedModel> {
  return resolved(box, await modelOf(db, input.organizationId, input.id));
}

/** Keeps the outcome of a model's test. */
export async function saveProbe(db: Db, modelId: string, checks: ProbeCheck[]): Promise<void> {
  await db.query('UPDATE ai_models SET probe = $2::jsonb, probed_at = now() WHERE id = $1', [modelId, JSON.stringify(checks)]);
}

/** Every usable model of the organization, for choosing one to evaluate. */
export async function modelsOf(db: Db, organizationId: string): Promise<ModelChoice[]> {
  const rows = await db.query<Joined>(`${JOINED} WHERE p.organization_id = $1 ORDER BY p.name, m.label, m.model`, [organizationId]);
  return rows.filter((r) => !isRetired(r)).map((r) => ({ id: r.id, label: labelOf(r), provider: r.provider_name }));
}
