import { useState, type FormEvent, useId } from 'react';
import { admin, type AiProvider } from '../api';
import { t } from '../i18n';
import { confirmAction, ErrorText, formatDate, formatUsd, Notice, SettingRow, SettingsSection, useAction, useLoad } from '../ui';
import { AiModelsSettings } from './AdminAiModels';
import { AiSpending } from './AdminAiSpending';

/** Services that speak the OpenAI API: a click fills in the address; the model is the admin's to name. */
const PRESETS: { label: string; url: string; model: string }[] = [
  { label: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-…' },
  { label: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-…' },
  { label: 'Mistral', url: 'https://api.mistral.ai/v1', model: 'mistral-large-latest' },
  { label: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'vendor/model' },
  { label: 'Ollama', url: 'http://localhost:11434/v1', model: 'llama3.3' },
];

/**
 * The organization's assistant: Claude through Anthropic's API, or a model
 * behind an OpenAI-compatible API; its key (stored encrypted, never shown
 * again), the model, and how much each team may spend per month.
 */
export function AssistantSettings({ org }: { org: string }) {
  const uid = useId();
  const { data, error, reload } = useLoad(() => admin.organizationAi(org), [org]);
  const action = useAction();
  const [key, setKey] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [provider, setProvider] = useState<AiProvider | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [priceIn, setPriceIn] = useState<string | null>(null);
  const [priceOut, setPriceOut] = useState<string | null>(null);
  const [placeholder, setPlaceholder] = useState('');
  const [limit, setLimit] = useState<string | null>(null);
  const [teamLimits, setTeamLimits] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');

  if (error || !data) {
    return (
      <SettingsSection title={t('ai.title')}>
        <div className="set-row">{error ? <ErrorText>{error}</ErrorText> : <p className="muted">{t('app.loading')}</p>}</div>
      </SettingsSection>
    );
  }

  const providerValue: AiProvider = provider ?? data.provider ?? 'anthropic';
  const other = providerValue === 'openai';
  // Changing provider starts its fields over: a key, a model and an address belong to one provider.
  const switched = provider !== null && provider !== data.provider;
  // A Claude model the platform no longer offers is not among the choices: the admin picks one of them.
  const modelValue = model ?? (switched ? (other ? '' : (data.models[0]?.id ?? '')) : data.model_retired ? '' : data.model);
  const baseUrlValue = baseUrl ?? (switched ? '' : (data.base_url ?? ''));
  const priceInValue = priceIn ?? (switched || data.price_input === null ? '' : String(data.price_input));
  const priceOutValue = priceOut ?? (switched || data.price_output === null ? '' : String(data.price_output));
  const limitValue = limit ?? String(data.team_monthly_limit_usd);
  const askKey = !data.configured || replacing || switched;

  const reset = () => {
    setKey('');
    setReplacing(false);
    setProvider(null);
    setModel(null);
    setBaseUrl(null);
    setPriceIn(null);
    setPriceOut(null);
    setLimit(null);
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    setNotice('');
    void action.run(async () => {
      await admin.saveOrganizationAi(org, {
        provider: providerValue,
        ...(key.trim() ? { api_key: key.trim() } : {}),
        model: modelValue.trim(),
        team_monthly_limit_usd: Number(limitValue),
        ...(other
          ? {
              base_url: baseUrlValue.trim(),
              price_input: priceInValue.trim() === '' ? null : Number(priceInValue),
              price_output: priceOutValue.trim() === '' ? null : Number(priceOutValue),
            }
          : {}),
      });
      const checked = key.trim() || other;
      reset();
      setNotice(checked ? t('ai.keyChecked') : t('ai.saved'));
      await reload();
    });
  };

  const remove = async () => {
    if (!(await confirmAction(t('ai.confirmRemove'), { danger: true, confirm: t('common.remove') }))) return;
    setNotice('');
    void action.run(async () => {
      await admin.removeOrganizationAi(org);
      await reload();
    });
  };

  const saveTeam = (team: string) => {
    const raw = (teamLimits[team] ?? '').trim();
    void action.run(async () => {
      await admin.setTeamAiLimit(org, team, raw === '' ? null : Number(raw));
      setTeamLimits(({ [team]: _gone, ...rest }) => rest);
      await reload();
    });
  };

  return (
    <>
      <form onSubmit={save}>
        <SettingsSection title={t('sec.ai.title')} description={t('sec.ai.desc')} info={t('ai.intro')}>
          <SettingRow
            id={`${uid}-ai-provider`}
            plain
            label={t('ai.provider')}
            description={other ? t('sec.ai.openai') : undefined}
            info={other ? t('ai.provider.openaiIntro') : undefined}
            control={
              <div className="seg" role="radiogroup" aria-label={t('ai.provider')}>
                {(['anthropic', 'openai'] as const).map((p) => (
                  <button key={p} type="button" role="radio" aria-checked={providerValue === p} onClick={() => setProvider(p === data.provider ? null : p)}>
                    {t(p === 'anthropic' ? 'ai.provider.anthropic' : 'ai.provider.openai')}
                  </button>
                ))}
              </div>
            }
          />
          {other && (
            <SettingRow
              id={`${uid}-ai-base-url`}
              label={t('ai.baseUrl')}
              control={
                <input
                  id={`${uid}-ai-base-url`}
                  className="set-input wide"
                  required
                  spellCheck={false}
                  placeholder="https://api.openai.com/v1"
                  value={baseUrlValue}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              }
            >
              <div className="row wrap" role="group" aria-label={t('ai.presets')}>
                {PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className={`btn btn-small${baseUrlValue === p.url ? ' is-on' : ''}`}
                    aria-pressed={baseUrlValue === p.url}
                    onClick={() => {
                      setBaseUrl(p.url);
                      setPlaceholder(p.model);
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </SettingRow>
          )}
          <SettingRow
            id={`${uid}-ai-model`}
            label={other ? t('ai.modelName') : t('ai.model')}
            info={other ? undefined : t('ai.fallbackNote')}
            control={
              other ? (
                <input id={`${uid}-ai-model`} className="set-input" required spellCheck={false} placeholder={placeholder || 'gpt-…'} value={modelValue} onChange={(e) => setModel(e.target.value)} />
              ) : (
                <select id={`${uid}-ai-model`} value={modelValue} onChange={(e) => setModel(e.target.value)} required>
                  {data.model_retired && !switched && (
                    <option value="" disabled>
                      {t('ai.modelRetired.choose')}
                    </option>
                  )}
                  {data.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              )
            }
          >
            {!other && data.model_retired && !switched && (
              <Notice tone="warn" live={false}>
                <p>{t('ai.modelRetired', { model: data.model })}</p>
              </Notice>
            )}
          </SettingRow>
          <SettingRow
            id={`${uid}-ai-key`}
            plain={!askKey}
            label={t(other ? 'ai.keyOther' : 'ai.key')}
            description={
              askKey
                ? t(other ? 'ai.keyHintOther' : 'ai.keyHint')
                : data.key_hint
                  ? t('ai.keySaved', { hint: data.key_hint, when: data.updated_at ? formatDate(data.updated_at) : '' })
                  : undefined
            }
            control={
              askKey ? (
                <input
                  id={`${uid}-ai-key`}
                  className="set-input wide"
                  aria-describedby={`${uid}-ai-key-desc`}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  required={!other && (!data.configured || switched)}
                  value={key}
                  placeholder={other ? 'sk-…' : 'sk-ant-…'}
                  onChange={(e) => setKey(e.target.value)}
                />
              ) : (
                <>
                  <button type="button" className="btn btn-small" onClick={() => setReplacing(true)}>
                    {t('ai.replaceKey')}
                  </button>
                  <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" onClick={remove} disabled={action.busy}>
                    {t('ai.removeKey')}
                  </button>
                </>
              )
            }
          />
          {other && (
            <SettingRow
              id={`${uid}-ai-price-in`}
              label={t('sec.ai.prices')}
              description={t('sec.ai.pricesDesc')}
              control={
                <>
                  <input
                    id={`${uid}-ai-price-in`}
                    className="set-input narrow"
                    aria-label={t('ai.priceInput')}
                    placeholder={t('sec.ai.priceIn')}
                    type="number"
                    min={0}
                    step="any"
                    value={priceInValue}
                    onChange={(e) => setPriceIn(e.target.value)}
                  />
                  <input
                    className="set-input narrow"
                    aria-label={t('ai.priceOutput')}
                    placeholder={t('sec.ai.priceOut')}
                    type="number"
                    min={0}
                    step="any"
                    value={priceOutValue}
                    onChange={(e) => setPriceOut(e.target.value)}
                  />
                </>
              }
            />
          )}
          <SettingRow
            id={`${uid}-ai-limit`}
            label={t('sec.ai.limit')}
            description={t('sec.ai.limitDesc')}
            control={
              <input
                id={`${uid}-ai-limit`}
                className="set-input narrow"
                aria-describedby={`${uid}-ai-limit-desc`}
                type="number"
                min={0}
                step={1}
                required
                value={limitValue}
                onChange={(e) => setLimit(e.target.value)}
              />
            }
          />
          <div className="set-foot">
            <div className="set-foot-start">
              {notice && <span className="set-foot-note">{notice}</span>}
              <ErrorText>{action.error}</ErrorText>
            </div>
            {data.configured && (replacing || switched) && (
              <button type="button" className="btn" onClick={reset}>
                {t('common.cancel')}
              </button>
            )}
            <button type="submit" className="btn btn-primary" disabled={action.busy}>
              {data.configured ? t('common.save') : t('ai.turnOn')}
            </button>
          </div>
        </SettingsSection>
      </form>

      {data.configured && <AiModelsSettings org={org} data={data} reload={reload} />}

      {data.configured && (
        <SettingsSection wide title={t('ai.usageTitle')} description={t('ai.limitHint')}>
          <div className="table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('ai.team')}</th>
                  <th>{t('ai.used')}</th>
                  <th>{t('ai.limit')}</th>
                  <th>
                    <span className="sr-only">{t('common.save')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.teams.map((team) => (
                  <tr key={team.team}>
                    <td>{team.name}</td>
                    <td>{formatUsd(team.used_usd)}</td>
                    <td>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        aria-label={t('ai.limitFor', { team: team.name })}
                        placeholder={t('ai.limitDefault', { limit: formatUsd(data.team_monthly_limit_usd) })}
                        value={teamLimits[team.team] ?? (team.limit_usd === null ? '' : String(team.limit_usd))}
                        onChange={(e) => setTeamLimits({ ...teamLimits, [team.team]: e.target.value })}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={action.busy || teamLimits[team.team] === undefined}
                        onClick={() => saveTeam(team.team)}
                      >
                        {t('common.save')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SettingsSection>
      )}

      {data.configured && <AiSpending org={org} />}
    </>
  );
}
