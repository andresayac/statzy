import { useState, type FormEvent } from 'react';
import { Trash2, TriangleAlert } from 'lucide-react';
import { api, type Me } from '../api';
import { relativeTime, t, type MessageKey } from '../i18n';
import { confirmAction, CopyButton, ErrorText, formatDay, Icon, useAction, useLoad } from '../ui';

/** How long a new token lasts: days, or 0 until revoked. 90 unless chosen otherwise. */
const EXPIRY_DAYS = [30, 90, 365, 0] as const;

/** When a token stops working, as its list says it: on a day, already, or never. */
function expiryText(expiresAt: string | null): { text: string; ended: boolean } {
  if (!expiresAt) return { text: t('connect.noExpiry'), ended: false };
  const ended = new Date(expiresAt).getTime() <= Date.now();
  return { text: t(ended ? 'connect.expired' : 'connect.expires', { date: formatDay(expiresAt) }), ended };
}

/** Where the token goes: Claude Code takes a command; Claude Desktop, a block of its settings file. */
type Client = 'code' | 'desktop';

/** What to add to each client, with the token (or a placeholder for it until there is one). */
function setupFor(client: Client, url: string, token: string): string {
  if (client === 'code') return `claude mcp add --transport http statzy ${url} --header "Authorization: Bearer ${token}"`;
  // Claude Desktop reaches a server over HTTP through mcp-remote (Node.js). The header goes in an
  // environment variable, without a space after the colon, so no system splits it in two.
  return JSON.stringify(
    {
      mcpServers: {
        statzy: {
          command: 'npx',
          args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${AUTH_HEADER}'],
          env: { AUTH_HEADER: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
}

export function Connect({ team, mcpUrl }: { team: Me['teams'][number]; /** The platform's MCP address, for the instructions before a token exists. */ mcpUrl: string }) {
  const [client, setClient] = useState<Client>('code');
  const [name, setName] = useState('Claude Code');
  const [days, setDays] = useState<number>(90);
  const [created, setCreated] = useState<{ token: string; mcp_url: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [maxDays, setMaxDays] = useState<number | null>(null);
  const tokens = useLoad(
    () =>
      api.tokens().then((r) => {
        // An organization that limits tokens: only the lengths within it, and the longest of them chosen when 90 days is too long.
        // A server from before says nothing: no limit.
        const max = r.max_days ?? null;
        setMaxDays(max);
        if (max !== null) setDays((d) => (d === 0 || d > max ? max : d));
        return r.tokens;
      }),
    [],
  );
  const choices = EXPIRY_DAYS.filter((d) => maxDays === null || (d !== 0 && d <= maxDays));
  const creating = useAction();
  const revoking = useAction();

  const create = (e: FormEvent) => {
    e.preventDefault();
    void creating.run(async () => {
      const r = await api.createToken(name, days);
      setCreated({ token: r.token, mcp_url: r.mcp_url });
      await tokens.reload();
    });
  };

  const revoke = async (prefix: string, scope: 'mcp' | 'api' = 'mcp') => {
    if (!(await confirmAction(t(scope === 'api' ? 'connect.confirmRevokeApi' : 'connect.confirmRevoke', { prefix }), { danger: true, confirm: t('connect.revoke') }))) return;
    setNotice('');
    void revoking.run(async () => {
      await api.revokeToken(prefix);
      setNotice(t('connect.revoked'));
      await tokens.reload();
    });
  };

  const setup = setupFor(client, created?.mcp_url ?? mcpUrl, created?.token ?? '<token>');

  return (
    <section className="page narrow">
      <div className="page-head">
        <div>
          <h1>{t('connect.title')}</h1>
          <p className="muted">{t('connect.intro')}</p>
        </div>
      </div>

      {/* Each person signs in from their AI client (OAuth): no token to copy, their own access. */}
      <section className="panel stack connect-oauth">
        <h2>{t('connect.oauth.title')}</h2>
        <p className="muted">{t('connect.oauth.how')}</p>
        <div className="code-row">
          <code>{mcpUrl}</code>
          <CopyButton text={mcpUrl} />
        </div>
        <p className="muted small">{t('connect.oauth.code')}</p>
        <div className="code-row">
          <code>{`claude mcp add --transport http statzy ${mcpUrl}`}</code>
          <CopyButton text={`claude mcp add --transport http statzy ${mcpUrl}`} />
        </div>
        <p className="muted small">{t('connect.oauth.reach')}</p>
      </section>

      <h2 className="connect-or">{t('connect.oauth.orToken')}</h2>
      <ol className="steps">
        <li className="panel">
          <h2>{t('connect.step1', { team: team.name })}</h2>
          {!created ? (
            <>
              <form className="row" onSubmit={create}>
                <label className="field grow">
                  <span>{t('connect.tokenName')}</span>
                  <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
                </label>
                <label className="field">
                  <span>{t('connect.expiry')}</span>
                  <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                    {choices.map((d) => (
                      <option key={d} value={d}>
                        {t(`connect.expiry.${d}` as MessageKey)}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit" className="btn btn-primary field-button" disabled={creating.busy}>
                  {creating.busy ? t('connect.creating') : t('connect.create')}
                </button>
              </form>
              {maxDays !== null && <p className="muted small">{t('connect.expiryLimited', { days: maxDays })}</p>}
            </>
          ) : (
            <div className="stack">
              <div className="code-row">
                <code>{created.token}</code>
                <CopyButton text={created.token} />
              </div>
              <p className="warn-text">
                <Icon icon={TriangleAlert} />
                {t('connect.copyNow')}
              </p>
            </div>
          )}
          <ErrorText>{creating.error}</ErrorText>
        </li>
        <li className="panel stack">
          <div className="section-head">
            <h2>{t('connect.step2')}</h2>
            <div className="seg" role="radiogroup" aria-label={t('connect.client')}>
              {(['code', 'desktop'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={client === k}
                  onClick={() => {
                    setClient(k);
                    // The token's name follows, until one is created.
                    if (!created && (name === 'Claude Code' || name === 'Claude Desktop')) setName(k === 'code' ? 'Claude Code' : 'Claude Desktop');
                  }}
                >
                  {k === 'code' ? 'Claude Code' : 'Claude Desktop'}
                </button>
              ))}
            </div>
          </div>
          <p className="muted small">{t(client === 'code' ? 'connect.code.how' : 'connect.desktop.how')}</p>
          {/* Before a token exists, the same text with a placeholder where the token goes: nothing to copy yet. */}
          <div className={`code-row${created ? '' : ' code-placeholder'}`}>
            <code className={client === 'desktop' ? 'code-block' : undefined}>{setup}</code>
            {created && <CopyButton text={setup} />}
          </div>
          {!created && <p className="muted small">{t('connect.tokenFirst')}</p>}
        </li>
        <li className="panel">
          <h2>{t('connect.step3')}</h2>
          <p className="muted">{t('connect.example')}</p>
        </li>
      </ol>

      <ApiTokens choices={choices} days={days} onCreated={() => void tokens.reload()} />

      <div className="panel">
        <h2>{t('connect.tokens', { team: team.name })}</h2>
        {notice && (
          <p className="muted" role="status">
            {notice}
          </p>
        )}
        <ErrorText>{revoking.error}</ErrorText>
        {tokens.error ? (
          <ErrorText
            action={
              <button type="button" className="btn btn-small" onClick={() => void tokens.reload()}>
                {t('common.retry')}
              </button>
            }
          >
            {tokens.error}
          </ErrorText>
        ) : tokens.data === null ? (
          <p className="muted">{t('app.loading')}</p>
        ) : tokens.data.length === 0 ? (
          <p className="muted">{t('connect.noTokens')}</p>
        ) : (
          <ul className="token-list">
            {tokens.data.map((tk) => (
              <li key={tk.prefix}>
                <span>
                  <strong>{tk.name}</strong> <span className="muted small">{tk.prefix}…</span>{' '}
                  <span className="tag">{t(tk.scope === 'api' ? 'connect.kind.api' : 'connect.kind.mcp')}</span>
                </span>
                <span className="muted small">
                  {tk.last_used_at ? t('connect.lastUsed', { when: relativeTime(tk.last_used_at) }) : t('connect.neverUsed')} ·{' '}
                  <span className={expiryText(tk.expires_at).ended ? 'warn-text' : undefined}>{expiryText(tk.expires_at).text}</span>
                </span>
                <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" onClick={() => void revoke(tk.prefix, tk.scope)} disabled={revoking.busy} aria-label={`${t('connect.revoke')} ${tk.name}`}>
                  <Icon icon={Trash2} />
                  {t('connect.revoke')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/**
 * A token for scripts, spreadsheets and automation tools: it opens the read API (/api/v1), never the assistant's
 * endpoint, and shows once, with a call to try it.
 */
function ApiTokens(props: { choices: readonly number[]; days: number; onCreated: () => void }) {
  const [name, setName] = useState('Spreadsheet');
  const [picked, setDays] = useState(props.days);
  // A length the organization does not allow (it said so after the page opened): the page's choice instead.
  const days = props.choices.includes(picked) ? picked : props.days;
  const [created, setCreated] = useState<{ token: string; url: string } | null>(null);
  const creating = useAction();
  const create = (e: FormEvent) => {
    e.preventDefault();
    void creating.run(async () => {
      const r = await api.createToken(name, days, 'api');
      setCreated({ token: r.token, url: r.api_url ?? `${location.origin}/api/v1` });
      props.onCreated();
    });
  };
  const example = `curl -H "Authorization: Bearer ${created?.token ?? '<token>'}" ${created?.url ?? `${location.origin}/api/v1`}/datasets`;
  return (
    <div className="panel stack">
      <h2>{t('connect.api.title')}</h2>
      <p className="muted">{t('connect.api.intro')}</p>
      {!created ? (
        <form className="row" onSubmit={create}>
          <label className="field grow">
            <span>{t('connect.tokenName')}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
          </label>
          <label className="field">
            <span>{t('connect.expiry')}</span>
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {props.choices.map((d) => (
                <option key={d} value={d}>
                  {t(`connect.expiry.${d}` as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn btn-primary field-button" disabled={creating.busy}>
            {creating.busy ? t('connect.creating') : t('connect.api.create')}
          </button>
        </form>
      ) : (
        <>
          <div className="code-row">
            <code>{created.token}</code>
            <CopyButton text={created.token} />
          </div>
          <p className="warn-text">
            <Icon icon={TriangleAlert} />
            {t('connect.copyNow')}
          </p>
        </>
      )}
      <ErrorText>{creating.error}</ErrorText>
      <p className="muted small">{t('connect.api.try')}</p>
      <div className={`code-row${created ? '' : ' code-placeholder'}`}>
        <code>{example}</code>
        {created && <CopyButton text={example} />}
      </div>
      <p className="muted small">{t('connect.api.more', { url: `${created?.url ?? `${location.origin}/api/v1`}/openapi.json` })}</p>
    </div>
  );
}
