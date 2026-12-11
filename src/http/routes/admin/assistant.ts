import { findTeam, type TeamRef } from '../../../admin.js';
import { log } from '../../../log.js';
import { removeOrganizationAdmin } from '../../../access.js';
import { checkApiKey } from '../../../ai/agent.js';
import { checkOpenAiKey } from '../../../ai/providers/openai-compatible.js';
import { checkBaseUrl, checkKeyShape, checkProvider, costOf, DEFAULT_MODEL, organizationSpending, organizationUsage, recordUsage, setTeamAiLimit, teamToCount, teamUsage } from '../../../ai/settings.js';
import { modelFor } from '../../../ai/models.js';
import { isServerKind, type ServerKind } from '../../../shared/ai.js';
import { probeModel } from '../../../ai/probe.js';
import { ANALYSIS_BUDGET } from '../../../ai/analysis.js';
import { MAX_EVAL_REPEATS, referenceCounts, startEval, teamEvals } from '../../../evals.js';
import { addModel, addProvider, aiCredentials, modelChoices, modelsOf, modelToProbe, providerFor, saveProbe, readAiSettings, removeAiKey, removeModel, removeProvider, saveAiSettings, setRoles, setTeamModels, updateModel, updateProvider } from '../../../ai/registry.js';
import { UserError } from '../../../errors.js';
import { body, str, type ApiApp } from '../../kit.js';
import { classifyTool, classifyTools, createApp, deleteApp, listApps, refreshApp, updateApp } from '../../../apps/apps.js';
import { endpointFor } from '../../../apps/accounts.js';
import { principalFor } from '../../../auth.js';
import { NOT_FOUND, list, int, type AdminContext } from './context.js';

/** A key saved for an API goes only to the address it was saved for: another address needs it again. */
function keyAgain(): UserError {
  return new UserError('The address changed: give the key again. A saved key is only sent to the address it was saved for.', 'invalid', 'ai.key_again');
}

/** Administration of what the assistant works with in a team: pages, components, guides and applications. */
export function assistantAdminRoutes(app: ApiApp, k: AdminContext) {
  const { services, options, db, pool, guarded, managedTeam, managedOrganization, audited } = k;

  /** The organization's assistant settings (never the key) and what each team spent this month. */
  app.get(
    '/api/admin/orgs/:org/ai',
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      return c.json({
        ...(await readAiSettings(db, org.id)),
        teams: await organizationUsage(db, { organizationId: org.id, timeZone: services.timeZone }),
      });
    }),
  );

  /** A new key is checked with the API before it is stored, sealed. */
  app.put(
    '/api/admin/orgs/:org/ai',
    audited('ai.settings'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const b = await body(c);
      const apiKey = str(b, 'api_key');
      const model = str(b, 'model');
      const current = await readAiSettings(db, org.id);
      const provider = b['provider'] === undefined ? current.provider : b['provider'];
      const baseUrlIn = str(b, 'base_url');
      if (provider === 'openai') {
        // Another provider's API is checked when its address or key changes (not on every save of the form),
        // with the kind of server it is; a local server may take no key.
        const storedUrl = current.provider === 'openai' ? current.base_url : null;
        const baseUrl = baseUrlIn !== undefined ? checkBaseUrl(baseUrlIn) : storedUrl;
        const newKey = apiKey?.trim() ? checkKeyShape(apiKey, 'openai') : '';
        const moved = baseUrl !== storedUrl;
        if (moved && !newKey && current.provider === 'openai' && current.key_hint) throw keyAgain();
        if (baseUrl && (newKey || moved || current.provider !== 'openai')) {
          const stored = current.provider === 'openai' ? await aiCredentials(db, pool.box, org.id) : null;
          const server = stored?.provider === 'openai' ? stored.server : 'standard';
          const check = await (options.checkOpenAiKey ?? checkOpenAiKey)({ baseUrl, apiKey: newKey || (stored?.apiKey ?? ''), server });
          if (!check.ok) throw new UserError(check.message, 'invalid', `ai.key_${check.reason}`);
        }
      } else if (apiKey?.trim()) {
        const key = checkKeyShape(apiKey);
        const check = await (options.checkAiKey ?? checkApiKey)(key, model ?? current.model);
        if (!check.ok) throw new UserError(check.message, 'invalid', `ai.key_${check.reason}`);
      }
      return c.json(
        await saveAiSettings(db, pool.box, {
          organizationId: org.id,
          userId: s.userId,
          apiKey,
          model,
          provider,
          ...(baseUrlIn !== undefined ? { baseUrl: baseUrlIn } : {}),
          ...(b['price_input'] !== undefined ? { priceInput: b['price_input'] } : {}),
          ...(b['price_output'] !== undefined ? { priceOutput: b['price_output'] } : {}),
          ...(b['team_monthly_limit_usd'] !== undefined ? { teamMonthlyLimitUsd: b['team_monthly_limit_usd'] } : {}),
        }),
      );
    }),
  );

  app.delete(
    '/api/admin/orgs/:org/ai',
    audited('ai.key_removed'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await removeAiKey(db, org.id);
      return c.json({ ok: true });
    }),
  );

  /** What the assistant cost in a month (?month=YYYY-MM; the current one by default): by day, team, person, model and task. */
  app.get(
    '/api/admin/orgs/:org/ai/usage',
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      return c.json(await organizationSpending(db, { organizationId: org.id, timeZone: services.timeZone, month: c.req.query('month') }));
    }),
  );

  /** A key (and an address, for an OpenAI-compatible API) is checked with the provider's API before it is stored. */
  const checkWithApi = async (kind: string, apiKey: string, baseUrl: string | null, server: ServerKind = 'standard') => {
    if (kind === 'openai') {
      if (!baseUrl) return;
      const check = await (options.checkOpenAiKey ?? checkOpenAiKey)({ baseUrl, apiKey, server });
      if (!check.ok) throw new UserError(check.message, 'invalid', `ai.key_${check.reason}`);
      return;
    }
    const check = await (options.checkAiKey ?? checkApiKey)(apiKey, DEFAULT_MODEL);
    if (!check.ok) throw new UserError(check.message, 'invalid', `ai.key_${check.reason}`);
  };

  /** Another provider, with its own key: Anthropic's API, or an OpenAI-compatible one at an address. */
  app.post(
    '/api/admin/orgs/:org/ai/providers',
    audited('ai.provider_add'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const b = await body(c);
      const kind = checkProvider(b['kind']);
      const apiKey = str(b, 'api_key')?.trim() ?? '';
      const baseUrl = kind === 'openai' && str(b, 'base_url')?.trim() ? checkBaseUrl(str(b, 'base_url')!) : null;
      if (apiKey) checkKeyShape(apiKey, kind);
      const server = isServerKind(b['server']) ? b['server'] : 'standard';
      if (apiKey || kind === 'openai') await checkWithApi(kind, apiKey, baseUrl, server);
      const id = await addProvider(db, pool.box, { organizationId: org.id, kind, name: b['name'], baseUrl: baseUrl ?? undefined, apiKey, server: b['server'] });
      return c.json({ id, ...(await readAiSettings(db, org.id)) });
    }),
  );

  app.patch(
    '/api/admin/orgs/:org/ai/providers/:id',
    audited('ai.provider_change'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const b = await body(c);
      const id = c.req.param('id');
      const current = await providerFor(db, pool.box, { organizationId: org.id, id });
      const apiKey = str(b, 'api_key')?.trim() || undefined;
      const baseUrlIn = current.kind === 'openai' ? str(b, 'base_url') : undefined;
      const baseUrl = baseUrlIn !== undefined ? checkBaseUrl(baseUrlIn) : current.baseUrl;
      if (apiKey) checkKeyShape(apiKey, current.kind);
      const moved = baseUrl !== current.baseUrl;
      if (moved && !apiKey && current.apiKey) throw keyAgain();
      const server = isServerKind(b['server']) ? b['server'] : current.server;
      if (apiKey || moved || server !== current.server) await checkWithApi(current.kind, apiKey ?? current.apiKey, baseUrl, server);
      await updateProvider(db, pool.box, { organizationId: org.id, id, name: b['name'], ...(baseUrlIn !== undefined ? { baseUrl: baseUrlIn } : {}), apiKey, server: b['server'] });
      return c.json(await readAiSettings(db, org.id));
    }),
  );

  app.delete(
    '/api/admin/orgs/:org/ai/providers/:id',
    audited('ai.provider_remove'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await removeProvider(db, { organizationId: org.id, id: c.req.param('id') });
      return c.json(await readAiSettings(db, org.id));
    }),
  );

  app.post(
    '/api/admin/orgs/:org/ai/providers/:id/models',
    audited('ai.model_add'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const b = await body(c);
      const id = await addModel(db, {
        organizationId: org.id,
        providerId: c.req.param('id'),
        model: b['model'],
        label: b['label'],
        priceInput: b['price_input'],
        priceOutput: b['price_output'],
        offered: b['offered'],
        maxOutputTokens: b['max_output_tokens'],
      });
      return c.json({ id, ...(await readAiSettings(db, org.id)) });
    }),
  );

  app.patch(
    '/api/admin/orgs/:org/ai/models/:id',
    audited('ai.model_change'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const b = await body(c);
      await updateModel(db, {
        organizationId: org.id,
        id: c.req.param('id'),
        label: b['label'],
        priceInput: b['price_input'],
        priceOutput: b['price_output'],
        offered: b['offered'],
        maxOutputTokens: b['max_output_tokens'],
      });
      return c.json(await readAiSettings(db, org.id));
    }),
  );

  app.delete(
    '/api/admin/orgs/:org/ai/models/:id',
    audited('ai.model_remove'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await removeModel(db, { organizationId: org.id, id: c.req.param('id') });
      return c.json(await readAiSettings(db, org.id));
    }),
  );

  /**
   * Tests a model with a few tiny calls (a few cents, counted in the admin's
   * team) and keeps what passed: an answer, a tool call, the tool's result, a
   * picture, a system message in the middle of a conversation.
   */
  app.post(
    '/api/admin/orgs/:org/ai/models/:id/test',
    audited('ai.model_test'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      const creds = await modelToProbe(db, pool.box, { organizationId: org.id, id: c.req.param('id') });
      const teamId = await teamToCount(db, org.id, s.userId);
      if (!teamId) throw new UserError('The organization needs a team first: what the assistant spends is counted in one.', 'invalid', 'design.no_team');
      const usage = await teamUsage(db, { teamId, timeZone: services.timeZone });
      if (usage.used_usd >= usage.limit_usd) throw new UserError("This team has used this month's assistant budget.", 'invalid', 'ai.limit');
      const started = Date.now();
      const result = await probeModel(modelFor(creds, options.model), creds.model, c.req.raw.signal);
      for (const u of result.usage) {
        await recordUsage(db, {
          organizationId: org.id,
          teamId,
          userId: s.userId,
          conversationId: null,
          model: creds.model,
          cost: costOf(u, creds.model, creds.price),
          provider: creds.provider,
          purpose: 'probe',
          modelId: creds.modelId,
        });
      }
      await saveProbe(db, creds.modelId, result.checks);
      log.info('ai', 'Tested a model', { model: creds.model, ms: Date.now() - started, passed: result.checks.filter((x) => x.ok).length, checks: result.checks.length });
      return c.json(await readAiSettings(db, org.id));
    }),
  );

  /** The team's evaluations of models on its reference questions, and what starting one needs. */
  app.get(
    '/api/admin/teams/:org/:team/evals',
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      // Counted, not read: the page asks again every few seconds while one runs.
      const counts = await referenceCounts(db, team.id);
      const { defaults } = await modelChoices(db, { organizationId: team.organizationId, teamId: team.id });
      return c.json({
        runs: await teamEvals(db, team.id),
        cases: counts.cases,
        // Of them, the ones a lead verified: their answers are compared figure by figure.
        verified: counts.verified,
        // The model the team's analyses use: what checks after a guide change run with.
        analysis_model: defaults.analysis?.id ?? null,
        models: await modelsOf(db, team.organizationId),
        max_usd_per_question: ANALYSIS_BUDGET.usd,
        max_repeats: MAX_EVAL_REPEATS,
      });
    }),
  );

  /** Asks the team's reference questions again with a model, in the background, as the lead who starts it. */
  app.post(
    '/api/admin/teams/:org/:team/evals',
    audited('eval.start'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const who = await principalFor(db, s.userId, team.id);
      if (!who) throw new UserError('Only a member of the team can ask its questions again: they run with your access to its data.', 'invalid', 'eval.not_member');
      const b = await body(c);
      const started = await startEval(services, who, { modelId: b['model_id'], repeats: b['repeats'], reason: b['reason'] }, { model: options.model });
      return c.json({ id: started.id, cases: started.cases, max_usd: started.max_usd });
    }),
  );

  /** Which model does each task: { build, plan, analysis, scheduled, vision }; those left out keep theirs. */
  app.put(
    '/api/admin/orgs/:org/ai/roles',
    audited('ai.roles'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await setRoles(db, { organizationId: org.id, roles: (await body(c))['roles'] });
      return c.json(await readAiSettings(db, org.id));
    }),
  );

  /** The offered models a team may choose; an empty list lets it choose every one. */
  app.put(
    '/api/admin/orgs/:org/teams/:team/ai/models',
    audited('ai.team_models'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      let team: TeamRef;
      try {
        team = await findTeam(db, `${org.slug}/${c.req.param('team')}`);
      } catch {
        throw new UserError(NOT_FOUND, 'not_found', 'admin.not_found');
      }
      await setTeamModels(db, { organizationId: org.id, teamId: team.id, models: (await body(c))['models'] });
      return c.json(await readAiSettings(db, org.id));
    }),
  );

  /** A team's own monthly limit (null: the organization's). Set by whoever pays: organization admins. */
  app.put(
    '/api/admin/orgs/:org/teams/:team/ai',
    audited('ai.team_limit'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      let team: TeamRef;
      try {
        team = await findTeam(db, `${org.slug}/${c.req.param('team')}`);
      } catch {
        throw new UserError(NOT_FOUND, 'not_found', 'admin.not_found');
      }
      await setTeamAiLimit(db, team.id, (await body(c))['limit_usd'] ?? null);
      return c.json({ ok: true });
    }),
  );

  app.delete(
    '/api/admin/orgs/:org/admins/:email',
    audited('org_admin.remove'),
    guarded(async (c, s) => {
      const org = await managedOrganization(c, s.userId);
      await removeOrganizationAdmin(db, { organization: org.slug, email: c.req.param('email') ?? '' });
      return c.json({ ok: true });
    }),
  );

  // ------------------------------------------------------------ applications

  // The team's other applications, through their MCP servers: the assistant reads the tools a lead enables.
  const seconds = (v: unknown) => int(v, 'The time limit', 1, 120);

  app.get(
    '/api/admin/teams/:org/:team/apps',
    guarded(async (c, s) => c.json(await listApps(db, (await managedTeam(c, s.userId)).id))),
  );

  app.post(
    '/api/admin/teams/:org/:team/apps',
    audited('app.create'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const made = await createApp(db, pool.box, {
        teamId: team.id,
        by: s.userId,
        name: str(b, 'name') ?? '',
        description: str(b, 'description'),
        url: str(b, 'url') ?? '',
        header_name: str(b, 'header_name'),
        secret: str(b, 'secret'),
        timeout_s: seconds(b['timeout_s']),
        sign_in: str(b, 'sign_in'),
      });
      return c.json({ ok: true, ...made });
    }),
  );

  app.patch(
    '/api/admin/teams/:org/:team/apps/:name',
    audited('app.update'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const changes = await updateApp(db, pool.box, {
        teamId: team.id,
        name: c.req.param('name') ?? '',
        description: str(b, 'description'),
        url: str(b, 'url'),
        header_name: b['header_name'] === null ? null : str(b, 'header_name'),
        secret: str(b, 'secret'),
        timeout_s: seconds(b['timeout_s']),
        sign_in: str(b, 'sign_in'),
      });
      return c.json({ ok: true, ...changes });
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/apps/:name',
    audited('app.delete'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await deleteApp(db, team.id, c.req.param('name') ?? '');
      return c.json({ ok: true });
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/apps/:name/refresh',
    audited('app.refresh'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      // Without a key of the team's, the lead's own account reads them.
      const asLead = (row: Parameters<typeof endpointFor>[1]) => endpointFor({ db, box: pool.box, publicUrl: options.publicUrl }, row, s.userId);
      return c.json({ ok: true, ...(await refreshApp(db, pool.box, team.id, c.req.param('name') ?? '', asLead)) });
    }),
  );

  const hashesOf = (v: unknown): Record<string, string> | undefined =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
      : undefined;

  // The same decision about several tools at once.
  app.put(
    '/api/admin/teams/:org/:team/apps/:name/tools',
    audited('app.tools_class'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const result = await classifyTools(db, {
        teamId: team.id,
        app: c.req.param('name') ?? '',
        tools: list(b['tools']) ?? [],
        class: str(b, 'class') ?? '',
        by: s.userId,
        // The versions the lead was shown, by tool: a decision is for them.
        hashes: hashesOf(b['hashes']),
      });
      return c.json({ ok: true, ...result });
    }),
  );

  app.put(
    '/api/admin/teams/:org/:team/apps/:name/tools/:tool',
    audited('app.tool_class'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const result = await classifyTool(db, {
        teamId: team.id,
        app: c.req.param('name') ?? '',
        tool: c.req.param('tool') ?? '',
        class: str(b, 'class') ?? '',
        by: s.userId,
        max_per_turn: int(b['max_per_turn'], 'Calls per question', 1, 50),
        max_per_day: int(b['max_per_day'], 'Calls per day', 1, 100_000),
        hash: str(b, 'hash'),
      });
      return c.json({ ok: true, ...result });
    }),
  );
}
