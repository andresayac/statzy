import { useState, type FormEvent } from 'react';
import { Trash2, TriangleAlert } from 'lucide-react';
import { api, type Me } from '../api';
import { relativeTime, t } from '../i18n';
import { confirmAction, CopyButton, ErrorText, Icon, useAction, useLoad } from '../ui';

/** Where the token goes: Claude Code takes a command; Claude Desktop, a block of its settings file. */
type Client = 'code' | 'desktop';

/** What to add to each client, with the token (or a placeholder for it until there is one). */
function setupFor(client: Client, url: string, token: string): string {
  if (client === 'code') return `claude mcp add --transport http dashboards ${url} --header "Authorization: Bearer ${token}"`;
  // Claude Desktop reaches a server over HTTP through mcp-remote (Node.js). The header goes in an
  // environment variable, without a space after the colon, so no system splits it in two.
  return JSON.stringify(
    {
      mcpServers: {
        dashboards: {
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
  const [created, setCreated] = useState<{ token: string; mcp_url: string } | null>(null);
  const [notice, setNotice] = useState('');
  const tokens = useLoad(() => api.tokens().then((r) => r.tokens), []);
  const creating = useAction();
  const revoking = useAction();

  const create = (e: FormEvent) => {
    e.preventDefault();
    void creating.run(async () => {
      const r = await api.createToken(name);
      setCreated({ token: r.token, mcp_url: r.mcp_url });
      await tokens.reload();
    });
  };

  const revoke = async (prefix: string) => {
    if (!(await confirmAction(t('connect.confirmRevoke', { prefix }), { danger: true, confirm: t('connect.revoke') }))) return;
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

      <ol className="steps">
        <li className="panel">
          <h2>{t('connect.step1', { team: team.name })}</h2>
          {!created ? (
            <form className="row" onSubmit={create}>
              <label className="field grow">
                <span>{t('connect.tokenName')}</span>
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
              </label>
              <button type="submit" className="btn btn-primary field-button" disabled={creating.busy}>
                {creating.busy ? t('connect.creating') : t('connect.create')}
              </button>
            </form>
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
                  <strong>{tk.name}</strong> <span className="muted small">{tk.prefix}…</span>
                </span>
                <span className="muted small">{tk.last_used_at ? t('connect.lastUsed', { when: relativeTime(tk.last_used_at) }) : t('connect.neverUsed')}</span>
                <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" onClick={() => void revoke(tk.prefix)} disabled={revoking.busy} aria-label={`${t('connect.revoke')} ${tk.name}`}>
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
