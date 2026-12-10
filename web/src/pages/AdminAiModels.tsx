import { useState, type FormEvent, useId } from 'react';
import {
  admin,
  AI_ROLES,
  SERVER_KINDS,
  type AiModelView,
  type AiProvider,
  type AiProviderView,
  type AiRole,
  type OrganizationAi,
  type ProbeCheck,
  type ServerKind,
} from '../api';
import { t } from '../i18n';
import { confirmAction, ErrorText, formatDate, SettingRow, SettingsSection, useAction } from '../ui';

/** A model with the provider it runs at. */
type Listed = AiModelView & { provider: AiProviderView };

const NEW = '__new__';
const SERVERS = Object.keys(SERVER_KINDS) as ServerKind[];

/** A model's last test: how many checks passed, and each one when opened. */
function ProbeResult({ probe, at }: { probe: ProbeCheck[] | null; at: string | null }) {
  if (!probe || !at) return <span className="muted">{t('ai.probe.never')}</span>;
  const passed = probe.filter((c) => c.ok).length;
  return (
    <details className="probe">
      <summary className={passed === probe.length ? 'probe-ok' : 'probe-some'}>{t('ai.probe.result', { ok: passed, n: probe.length })}</summary>
      <ul>
        {probe.map((c) => (
          <li key={c.check} className={c.ok ? 'probe-ok' : 'probe-fail'}>
            {c.ok ? '✓' : '✗'} {t(`ai.probe.check.${c.check}`)}
            {!c.ok && c.detail && <span className="muted"> · {c.detail}</span>}
          </li>
        ))}
      </ul>
      <p className="muted small">{formatDate(at)}</p>
    </details>
  );
}

/**
 * More models than the main one, from the same provider or others, and which
 * model does each task: building, planning, analysis, scheduled questions and
 * reading a picture. Models the organization offers may be chosen by people
 * for a conversation, by every team or only by those whose list names them.
 */
export function AiModelsSettings({ org, data, reload }: { org: string; data: OrganizationAi; reload: () => Promise<unknown> }) {
  const uid = useId();
  const action = useAction();
  const models: Listed[] = data.providers.flatMap((provider) => provider.models.map((m) => ({ ...m, provider })));
  const inUse = new Set(Object.values(data.roles));
  const offered = models.filter((m) => m.offered && !m.retired);

  const run = (task: () => Promise<unknown>) => void action.run(async () => {
    await task();
    await reload();
  });

  const remove = async (m: Listed) => {
    if (!(await confirmAction(t('ai.models.confirmRemove', { model: m.name }), { danger: true, confirm: t('common.remove') }))) return;
    run(() => admin.removeAiModel(org, m.id));
  };

  const removeProvider = async (p: AiProviderView) => {
    if (!(await confirmAction(t('ai.models.confirmRemoveProvider', { name: p.name }), { danger: true, confirm: t('common.remove') }))) return;
    run(() => admin.removeAiProvider(org, p.id));
  };

  const test = async (m: Listed) => {
    if (!(await confirmAction(t('ai.probe.confirm', { model: m.name }), { confirm: t('ai.probe.test') }))) return;
    run(() => admin.testAiModel(org, m.id));
  };

  const price = (m: Listed) =>
    m.provider.kind === 'anthropic'
      ? t('ai.models.platformPrice')
      : t('ai.models.priceValue', { input: String(m.price_input ?? '–'), output: String(m.price_output ?? '–') });

  return (
    <>
      <SettingsSection wide title={t('ai.models.title')} description={t('ai.models.desc')}>
        <div className="table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>{t('ai.models.model')}</th>
                <th>{t('ai.models.provider')}</th>
                <th>{t('ai.models.price')}</th>
                <th>{t('ai.models.offered')}</th>
                <th>{t('ai.probe.last')}</th>
                <th>
                  <span className="sr-only">{t('common.remove')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.id}>
                  <td>
                    {m.name}
                    {m.name !== m.model && <span className="muted"> · {m.model}</span>}
                    {m.retired && <span className="muted"> · {t('ai.models.retired')}</span>}
                  </td>
                  <td>{m.provider.name}</td>
                  <td>{price(m)}</td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={t('ai.models.offeredFor', { model: m.name })}
                      checked={m.offered}
                      disabled={action.busy || (m.retired && !m.offered)}
                      onChange={(e) => run(() => admin.updateAiModel(org, m.id, { offered: e.target.checked }))}
                    />
                  </td>
                  <td>
                    <ProbeResult probe={m.probe} at={m.probed_at} />
                  </td>
                  <td className="row">
                    {!m.retired && (
                      <button type="button" className="btn btn-small" disabled={action.busy} onClick={() => void test(m)} aria-label={t('ai.probe.testModel', { model: m.name })}>
                        {t('ai.probe.test')}
                      </button>
                    )}
                    {!inUse.has(m.id) && (
                      <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} onClick={() => void remove(m)}>
                        {t('common.remove')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="table-wrap">
          <table className="admin-table">
            <caption className="sr-only">{t('ai.providers.caption')}</caption>
            <thead>
              <tr>
                <th>{t('ai.models.provider')}</th>
                <th>{t('ai.providers.address')}</th>
                <th>{t('ai.server')}</th>
                <th>
                  <span className="sr-only">{t('common.remove')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.providers.map((p) => (
                <tr key={p.id}>
                  <td>
                    {p.name}
                    {p.key_hint && <span className="muted"> · {p.key_hint}</span>}
                  </td>
                  <td>{p.kind === 'anthropic' ? t('ai.provider.anthropic') : p.base_url}</td>
                  <td>
                    {p.kind === 'openai' && (
                      <select
                        aria-label={t('ai.serverOf', { name: p.name })}
                        value={p.server}
                        disabled={action.busy}
                        onChange={(e) => run(() => admin.updateAiProvider(org, p.id, { server: e.target.value as ServerKind }))}
                      >
                        {SERVERS.map((k) => (
                          <option key={k} value={k}>
                            {t(`ai.server.${k}`)}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td>
                    {!p.models.some((m) => inUse.has(m.id)) && (
                      <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} onClick={() => void removeProvider(p)}>
                        {t('ai.models.removeProvider', { name: p.name })}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <AddModel org={org} data={data} onAdded={reload} />
        <div className="set-row">
          <ErrorText>{action.error}</ErrorText>
        </div>
      </SettingsSection>

      <SettingsSection title={t('ai.roles.title')} description={t('ai.roles.desc')}>
        {AI_ROLES.map((role) => (
          <SettingRow
            key={role}
            id={`${uid}-ai-role-${role}`}
            label={t(`ai.role.${role}`)}
            control={
              <select
                id={`${uid}-ai-role-${role}`}
                value={data.roles[role] ?? ''}
                disabled={action.busy}
                onChange={(e) => run(() => admin.setAiRoles(org, { [role]: e.target.value } as Partial<Record<AiRole, string>>))}
              >
                {models
                  .filter((m) => !m.retired || m.id === data.roles[role])
                  .map((m) => (
                    <option key={m.id} value={m.id} disabled={m.retired}>
                      {m.name} · {m.provider.name}
                    </option>
                  ))}
              </select>
            }
          />
        ))}
      </SettingsSection>

      {offered.length > 0 && (
        <SettingsSection wide title={t('ai.teamModels.title')} description={t('ai.teamModels.desc')}>
          <div className="table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('ai.team')}</th>
                  {offered.map((m) => (
                    <th key={m.id}>{m.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.teams.map((team) => {
                  const list = data.team_models[team.team] ?? [];
                  // No list: every offered model.
                  const allowed = (id: string) => list.length === 0 || list.includes(id);
                  // The server reads no list as every model: the last one ticked stays, or unticking it would allow them all.
                  const ticked = offered.filter((o) => allowed(o.id)).length;
                  return (
                    <tr key={team.team}>
                      <td>{team.name}</td>
                      {offered.map((m) => (
                        <td key={m.id}>
                          <input
                            type="checkbox"
                            aria-label={t('ai.teamModels.for', { team: team.name, model: m.name })}
                            checked={allowed(m.id)}
                            disabled={action.busy || (allowed(m.id) && ticked === 1)}
                            title={allowed(m.id) && ticked === 1 ? t('ai.teamModels.last') : undefined}
                            onChange={(e) => {
                              const next = offered.filter((o) => (o.id === m.id ? e.target.checked : allowed(o.id))).map((o) => o.id);
                              // Every offered model ticked is the same as no list.
                              run(() => admin.setTeamAiModels(org, team.team, next.length === offered.length ? [] : next));
                            }}
                          />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </SettingsSection>
      )}
    </>
  );
}

/** Adds a model to a provider the organization has, or to a new one with its own key. */
function AddModel({ org, data, onAdded }: { org: string; data: OrganizationAi; onAdded: () => Promise<unknown> }) {
  const uid = useId();
  const action = useAction();
  const [providerId, setProviderId] = useState(data.providers[0]?.id ?? NEW);
  const [kind, setKind] = useState<AiProvider>('openai');
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [label, setLabel] = useState('');
  const [priceIn, setPriceIn] = useState('');
  const [priceOut, setPriceOut] = useState('');
  const [server, setServer] = useState<ServerKind>('standard');
  const [maxOutput, setMaxOutput] = useState('');
  const fresh = providerId === NEW || !data.providers.some((p) => p.id === providerId);
  const providerKind: AiProvider = fresh ? kind : data.providers.find((p) => p.id === providerId)!.kind;
  const claude = providerKind === 'anthropic';
  const had = new Set(data.providers.find((p) => p.id === providerId)?.models.map((m) => m.model) ?? []);
  const claudeChoices = data.models.filter((m) => !had.has(m.id));
  const modelValue = claude ? model || claudeChoices[0]?.id || '' : model;

  const add = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const target = fresh
        ? (
            await admin.addAiProvider(org, {
              kind,
              ...(kind === 'openai' ? { base_url: baseUrl.trim(), server } : {}),
              ...(key.trim() ? { api_key: key.trim() } : {}),
            })
          ).id
        : providerId;
      await admin.addAiModel(org, target, {
        model: modelValue.trim(),
        ...(label.trim() ? { label: label.trim() } : {}),
        ...(claude
          ? {}
          : {
              price_input: priceIn.trim() === '' ? null : Number(priceIn),
              price_output: priceOut.trim() === '' ? null : Number(priceOut),
              ...(maxOutput.trim() ? { max_output_tokens: Number(maxOutput) } : {}),
            }),
      });
      setProviderId(target);
      setKey('');
      setModel('');
      setLabel('');
      setPriceIn('');
      setPriceOut('');
      setMaxOutput('');
      await onAdded();
    });
  };

  return (
    <form onSubmit={add} aria-label={t('ai.models.add')}>
      <SettingRow
        id={`${uid}-ai-add-provider`}
        label={t('ai.models.addTo')}
        control={
          <select id={`${uid}-ai-add-provider`} value={fresh ? NEW : providerId} onChange={(e) => setProviderId(e.target.value)}>
            {data.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value={NEW}>{t('ai.models.newProvider')}</option>
          </select>
        }
      />
      {fresh && (
        <>
          <SettingRow
            id={`${uid}-ai-add-kind`}
            plain
            label={t('ai.models.newKind')}
            control={
              <div className="seg" role="radiogroup" aria-label={t('ai.models.newKind')}>
                {(['anthropic', 'openai'] as const).map((p) => (
                  <button key={p} type="button" role="radio" aria-checked={kind === p} onClick={() => setKind(p)}>
                    {t(p === 'anthropic' ? 'ai.provider.anthropic' : 'ai.provider.openai')}
                  </button>
                ))}
              </div>
            }
          />
          {kind === 'openai' && (
            <SettingRow
              id={`${uid}-ai-add-server`}
              label={t('ai.models.newServer')}
              control={
                <select id={`${uid}-ai-add-server`} value={server} onChange={(e) => setServer(e.target.value as ServerKind)}>
                  {SERVERS.map((k) => (
                    <option key={k} value={k}>
                      {t(`ai.server.${k}`)}
                    </option>
                  ))}
                </select>
              }
            />
          )}
          {kind === 'openai' && (
            <SettingRow
              id={`${uid}-ai-add-url`}
              label={t('ai.models.newUrl')}
              control={
                <input
                  id={`${uid}-ai-add-url`}
                  className="set-input wide"
                  required
                  spellCheck={false}
                  placeholder="https://api.openai.com/v1"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              }
            />
          )}
          <SettingRow
            id={`${uid}-ai-add-key`}
            label={t('ai.models.newKey')}
            control={
              <input
                id={`${uid}-ai-add-key`}
                className="set-input wide"
                type="password"
                autoComplete="off"
                spellCheck={false}
                required={kind === 'anthropic'}
                placeholder={kind === 'openai' ? 'sk-…' : 'sk-ant-…'}
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            }
          />
        </>
      )}
      <SettingRow
        id={`${uid}-ai-add-model`}
        label={t('ai.models.newModel')}
        control={
          claude ? (
            <select id={`${uid}-ai-add-model`} value={modelValue} onChange={(e) => setModel(e.target.value)} required>
              {claudeChoices.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          ) : (
            <input id={`${uid}-ai-add-model`} className="set-input" required spellCheck={false} placeholder="gpt-…" value={model} onChange={(e) => setModel(e.target.value)} />
          )
        }
      />
      <SettingRow
        id={`${uid}-ai-add-label`}
        label={t('ai.models.label')}
        control={<input id={`${uid}-ai-add-label`} className="set-input" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />}
      />
      {!claude && (
        <SettingRow
          id={`${uid}-ai-add-max-output`}
          label={t('ai.models.maxOutput')}
          control={
            <input
              id={`${uid}-ai-add-max-output`}
              className="set-input narrow"
              type="number"
              min={256}
              step={1}
              placeholder="16384"
              value={maxOutput}
              onChange={(e) => setMaxOutput(e.target.value)}
            />
          }
        />
      )}
      {!claude && (
        <SettingRow
          id={`${uid}-ai-add-price-in`}
          label={t('ai.models.newPrices')}
          control={
            <>
              <input
                id={`${uid}-ai-add-price-in`}
                className="set-input narrow"
                aria-label={t('ai.models.newPriceIn')}
                placeholder={t('sec.ai.priceIn')}
                type="number"
                min={0}
                step="any"
                required
                value={priceIn}
                onChange={(e) => setPriceIn(e.target.value)}
              />
              <input
                className="set-input narrow"
                aria-label={t('ai.models.newPriceOut')}
                placeholder={t('sec.ai.priceOut')}
                type="number"
                min={0}
                step="any"
                required
                value={priceOut}
                onChange={(e) => setPriceOut(e.target.value)}
              />
            </>
          }
        />
      )}
      <div className="set-foot">
        <div className="set-foot-start">
          <ErrorText>{action.error}</ErrorText>
        </div>
        <button type="submit" className="btn" disabled={action.busy || (claude && !modelValue)}>
          {t('ai.models.addButton')}
        </button>
      </div>
    </form>
  );
}
