import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OrganizationAi } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { AssistantSettings } from '../../web/src/pages/AdminAssistant';
import { ConfirmHost } from '../../web/src/ui';
import { fakeServer } from './fake-server';

/** The organization's assistant settings, and a model the platform no longer offers. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settings = (over: Partial<OrganizationAi> = {}): OrganizationAi => ({
  configured: true,
  key_hint: 'sk-…abcd',
  provider: 'anthropic',
  base_url: null,
  price_input: null,
  price_output: null,
  model: 'claude-old',
  team_monthly_limit_usd: 50,
  updated_at: '2026-12-01T10:00:00Z',
  models: [
    { id: 'claude-new', label: 'Claude New' },
    { id: 'claude-fast', label: 'Claude Fast' },
  ],
  teams: [{ team: 'demo/spain', name: 'Spain', used_usd: 3, limit_usd: null }],
  providers: [
    {
      id: 'p1',
      name: 'Anthropic',
      kind: 'anthropic',
      server: 'standard',
      base_url: null,
      key_hint: 'sk-…abcd',
      updated_at: '2026-12-01T10:00:00Z',
      models: [
        { id: 'm1', model: 'claude-old', label: '', name: 'claude-old', price_input: null, price_output: null, offered: false, retired: true, max_output_tokens: null, probe: null, probed_at: null },
      ],
    },
  ],
  roles: { build: 'm1', plan: 'm1', analysis: 'm1', scheduled: 'm1', vision: 'm1' },
  team_models: {},
  ...over,
});

function setup(first: OrganizationAi) {
  let current = first;
  const server = fakeServer({
    'GET /api/admin/orgs/demo/ai': () => current,
    'PUT /api/admin/orgs/demo/ai': (r) => {
      current = settings({ model: (r.body as { model: string }).model, model_retired: false });
      return current;
    },
  });
  render(<AssistantSettings org="demo" />);
  return server;
}

const modelSelect = () => screen.getByRole('combobox', { name: t('ai.model') }) as HTMLSelectElement;

describe('AssistantSettings', () => {
  it('warns that the chosen model is retired, and makes the admin choose another before saving', async () => {
    const server = setup(settings({ model_retired: true }));
    await screen.findByText(t('ai.modelRetired', { model: 'claude-old' }));
    // The retired model is not among the choices: nothing is chosen yet.
    expect(modelSelect().value).toBe('');
    const placeholder = screen.getByRole('option', { name: t('ai.modelRetired.choose') }) as HTMLOptionElement;
    expect(placeholder.disabled).toBe(true);
    expect(modelSelect().required).toBe(true);
    expect(modelSelect().checkValidity()).toBe(false);

    const user = userEvent.setup({ delay: null });
    await user.selectOptions(modelSelect(), 'claude-fast');
    await user.click(within(modelSelect().form!).getByRole('button', { name: t('common.save') }));
    await waitFor(() => expect(server.to('PUT /api/admin/orgs/demo/ai')).toHaveLength(1));
    expect(server.to('PUT /api/admin/orgs/demo/ai')[0]!.body).toEqual({ provider: 'anthropic', model: 'claude-fast', team_monthly_limit_usd: 50 });
    await screen.findByText(t('ai.saved'));
    expect(screen.queryByText(t('ai.modelRetired', { model: 'claude-old' }))).toBeNull();
    expect(modelSelect().value).toBe('claude-fast');
  });

  it('switches to another provider: a known service fills the address, and the model and prices go with it', async () => {
    const server = setup(settings({ model: 'claude-new' }));
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('radio', { name: t('ai.provider.openai') }));
    // One line says what fits; the rest is behind the ⓘ.
    expect(screen.getByText(t('sec.ai.openai'))).toBeTruthy();
    expect(screen.queryByText(t('ai.provider.openaiIntro'))).toBeNull();
    // No Claude model list for another provider: its model is typed.
    expect(screen.queryByRole('combobox', { name: t('ai.model') })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Ollama' }));
    const address = screen.getByLabelText(t('ai.baseUrl')) as HTMLInputElement;
    expect(address.value).toBe('http://localhost:11434/v1');
    await user.type(screen.getByLabelText(t('ai.modelName')), 'llama3.3');
    // A local server takes no key: the field is there, not required.
    expect((screen.getByLabelText(new RegExp(`^${t('ai.keyOther')}`)) as HTMLInputElement).required).toBe(false);
    await user.type(screen.getByLabelText(t('ai.priceInput')), '0');
    await user.type(screen.getByLabelText(t('ai.priceOutput')), '0');
    // The settings form's own Save (each team's row has one too).
    await user.click(within(address.form!).getByRole('button', { name: t('common.save') }));
    await waitFor(() => expect(server.to('PUT /api/admin/orgs/demo/ai')).toHaveLength(1));
    expect(server.to('PUT /api/admin/orgs/demo/ai')[0]!.body).toEqual({
      provider: 'openai',
      model: 'llama3.3',
      base_url: 'http://localhost:11434/v1',
      price_input: 0,
      price_output: 0,
      team_monthly_limit_usd: 50,
    });
  });

  it('turns the assistant off only once the admin read all it deletes', async () => {
    const server = fakeServer({ 'GET /api/admin/orgs/demo/ai': () => settings(), 'DELETE /api/admin/orgs/demo/ai': () => ({ ok: true }) });
    render(<AssistantSettings org="demo" />);
    render(<ConfirmHost />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('ai.turnOff') }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain(t('ai.confirmTurnOff'));
    expect(t('ai.confirmTurnOff')).toMatch(/every provider with its key, every model with its prices and tests/);
    await user.click(within(dialog).getByRole('button', { name: t('ai.turnOff') }));
    await waitFor(() => expect(server.to('DELETE /api/admin/orgs/demo/ai')).toHaveLength(1));
  });

  it('shows the chosen model as it is when it is still offered', async () => {
    setup(settings({ model: 'claude-new' }));
    await waitFor(() => expect(modelSelect().value).toBe('claude-new'));
    expect(screen.queryByText(t('ai.modelRetired', { model: 'claude-new' }))).toBeNull();
    expect(screen.queryByRole('option', { name: t('ai.modelRetired.choose') })).toBeNull();
  });
});

describe('more models', () => {
  const claude = (id: string, model: string, name: string, offered = false) => ({
    id,
    model,
    label: '',
    name,
    price_input: null,
    price_output: null,
    offered,
    retired: false,
    max_output_tokens: null,
    probe: null,
    probed_at: null,
  });
  const two = (): Partial<OrganizationAi> => ({
    model: 'claude-new',
    teams: [{ team: 'spain', name: 'Spain', used_usd: 3, limit_usd: null }],
    providers: [
      {
        id: 'p1',
        name: 'Anthropic',
        kind: 'anthropic',
        server: 'standard',
        base_url: null,
        key_hint: 'sk-…abcd',
        updated_at: '2026-12-01T10:00:00Z',
        models: [claude('m1', 'claude-new', 'Claude New'), claude('m2', 'claude-fast', 'Claude Fast')],
      },
      {
        id: 'p2',
        name: 'Local',
        kind: 'openai',
        server: 'standard',
        base_url: 'http://localhost:11434/v1',
        key_hint: null,
        updated_at: '2026-12-01T10:00:00Z',
        models: [
          {
            id: 'm3',
            model: 'llama3.3',
            label: 'Local Llama',
            name: 'Local Llama',
            price_input: 0,
            price_output: 0,
            offered: true,
            retired: false,
            max_output_tokens: 8192,
            probe: [
              { check: 'text', ok: true, ms: 120 },
              { check: 'picture', ok: false, detail: 'This model does not read images.', ms: 80 },
            ],
            probed_at: '2026-12-09T10:00:00Z',
          },
        ],
      },
    ],
    roles: { build: 'm1', plan: 'm1', analysis: 'm1', scheduled: 'm1', vision: 'm1' },
  });

  function open(over: Partial<OrganizationAi>, routes: Parameters<typeof fakeServer>[0] = {}) {
    const current = settings(over);
    const server = fakeServer({ 'GET /api/admin/orgs/demo/ai': () => current, ...routes });
    render(<AssistantSettings org="demo" />);
    return server;
  }

  it('gives each task its model, offers a model to people, and narrows what a team may choose', async () => {
    const server = open(two(), {
      'PUT /api/admin/orgs/demo/ai/roles': () => settings(two()),
      'PATCH /api/admin/orgs/demo/ai/models/m2': () => settings(two()),
      'PUT /api/admin/orgs/demo/teams/spain/ai/models': () => settings(two()),
    });
    const user = userEvent.setup({ delay: null });
    const analysis = (await screen.findByRole('combobox', { name: t('ai.role.analysis') })) as HTMLSelectElement;
    expect(analysis.value).toBe('m1');
    await user.selectOptions(analysis, 'm3');
    await waitFor(() => expect(server.to('PUT /api/admin/orgs/demo/ai/roles')).toHaveLength(1));
    expect(server.to('PUT /api/admin/orgs/demo/ai/roles')[0]!.body).toEqual({ roles: { analysis: 'm3' } });

    await user.click(screen.getByRole('checkbox', { name: t('ai.models.offeredFor', { model: 'Claude Fast' }) }));
    await waitFor(() => expect(server.to('PATCH /api/admin/orgs/demo/ai/models/m2')).toHaveLength(1));
    expect(server.to('PATCH /api/admin/orgs/demo/ai/models/m2')[0]!.body).toEqual({ offered: true });

    // A model a task uses cannot be removed; the others can.
    const rows = screen.getAllByRole('row');
    const rowOf = (name: string) => rows.find((r) => within(r).queryByText(name))!;
    expect(within(rowOf('Claude New')).queryByRole('button', { name: t('common.remove') })).toBeNull();
    expect(within(rowOf('Claude Fast')).getByRole('button', { name: t('common.remove') })).toBeTruthy();

    // The only offered model of a team stays ticked: no list would let it choose every model.
    const only = screen.getByRole('checkbox', { name: t('ai.teamModels.for', { team: 'Spain', model: 'Local Llama' }) }) as HTMLInputElement;
    expect(only.checked).toBe(true);
    expect(only.disabled).toBe(true);
    expect(only.title).toBe(t('ai.teamModels.last'));
    await user.click(only);
    expect(server.to('PUT /api/admin/orgs/demo/teams/spain/ai/models')).toHaveLength(0);
  });

  it('narrows what a team may choose to the models left ticked, never to none', async () => {
    const data = two();
    data.providers![0]!.models[0]!.offered = true;
    let narrowed = false;
    const after = () => settings(narrowed ? { ...data, team_models: { spain: ['m1'] } } : data);
    const server = open(data, {
      'GET /api/admin/orgs/demo/ai': after,
      'PUT /api/admin/orgs/demo/teams/spain/ai/models': () => {
        narrowed = true;
        return after();
      },
    });
    const user = userEvent.setup({ delay: null });
    const box = (model: string) => screen.getByRole('checkbox', { name: t('ai.teamModels.for', { team: 'Spain', model }) }) as HTMLInputElement;
    await user.click(await screen.findByRole('checkbox', { name: t('ai.teamModels.for', { team: 'Spain', model: 'Local Llama' }) }));
    await waitFor(() => expect(server.to('PUT /api/admin/orgs/demo/teams/spain/ai/models')).toHaveLength(1));
    expect(server.to('PUT /api/admin/orgs/demo/teams/spain/ai/models')[0]!.body).toEqual({ models: ['m1'] });
    await waitFor(() => expect(box('Local Llama').checked).toBe(false));
    expect(box('Claude New')).toMatchObject({ checked: true, disabled: true });
    expect(box('Local Llama').disabled).toBe(false);
  });

  it('adds a model at a new provider: the provider first, with its key, then the model with its prices', async () => {
    const server = open(two(), {
      'POST /api/admin/orgs/demo/ai/providers': () => ({ ...settings(two()), id: 'p9' }),
      'POST /api/admin/orgs/demo/ai/providers/p9/models': () => ({ ...settings(two()), id: 'm9' }),
    });
    const user = userEvent.setup({ delay: null });
    // Claude's models are a list, without the ones the provider already has.
    const which = (await screen.findByRole('combobox', { name: t('ai.models.newModel') })) as HTMLSelectElement;
    expect([...which.options].map((o) => o.value)).toEqual([]);
    await user.selectOptions(screen.getByRole('combobox', { name: t('ai.models.addTo') }), '__new__');
    await user.type(screen.getByLabelText(t('ai.models.newUrl')), 'https://api.example.com/v1');
    await user.type(screen.getByLabelText(t('ai.models.newKey')), 'sk-example');
    await user.type(screen.getByLabelText(t('ai.models.newModel')), 'gpt-x');
    await user.type(screen.getByLabelText(t('ai.models.newPriceIn')), '1');
    await user.type(screen.getByLabelText(t('ai.models.newPriceOut')), '4');
    await user.click(screen.getByRole('button', { name: t('ai.models.addButton') }));
    await waitFor(() => expect(server.to('POST /api/admin/orgs/demo/ai/providers/p9/models')).toHaveLength(1));
    expect(server.to('POST /api/admin/orgs/demo/ai/providers')[0]!.body).toEqual({ kind: 'openai', base_url: 'https://api.example.com/v1', server: 'standard', api_key: 'sk-example' });
    expect(server.to('POST /api/admin/orgs/demo/ai/providers/p9/models')[0]!.body).toEqual({ model: 'gpt-x', price_input: 1, price_output: 4 });
  });

  it("tests a model after saying what it costs, shows the last test, and changes a provider's kind of server", async () => {
    const server = open(two(), {
      'POST /api/admin/orgs/demo/ai/models/m2/test': () => settings(two()),
      'PATCH /api/admin/orgs/demo/ai/providers/p2': () => settings(two()),
    });
    render(<ConfirmHost />);
    const user = userEvent.setup({ delay: null });
    // The last test of the local model: one of two passed, and what failed says why.
    const summary = await screen.findByText(t('ai.probe.result', { ok: 1, n: 2 }));
    await user.click(summary);
    expect(screen.getByText('This model does not read images.', { exact: false })).toBeTruthy();
    expect(screen.getAllByText(t('ai.probe.never')).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: t('ai.probe.testModel', { model: 'Claude Fast' }) }));
    expect(screen.getByRole('alertdialog').textContent).toContain(t('ai.probe.confirm', { model: 'Claude Fast' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: t('ai.probe.test') }));
    await waitFor(() => expect(server.to('POST /api/admin/orgs/demo/ai/models/m2/test')).toHaveLength(1));
    // Only an OpenAI-compatible provider has a kind of server.
    expect(screen.queryByRole('combobox', { name: t('ai.serverOf', { name: 'Anthropic' }) })).toBeNull();
    await user.selectOptions(screen.getByRole('combobox', { name: t('ai.serverOf', { name: 'Local' }) }), 'single-system');
    await waitFor(() => expect(server.to('PATCH /api/admin/orgs/demo/ai/providers/p2')).toHaveLength(1));
    expect(server.to('PATCH /api/admin/orgs/demo/ai/providers/p2')[0]!.body).toEqual({ server: 'single-system' });
  });
});
