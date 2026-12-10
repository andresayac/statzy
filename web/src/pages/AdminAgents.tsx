import { useState, type FormEvent, useId } from 'react';
import { KeyRound, RefreshCw, Trash2 } from 'lucide-react';
import { admin, type DatabaseAgent } from '../api';
import { plural, relativeTime, t } from '../i18n';
import { confirmAction, CopyButton, ErrorText, Icon, ListTable, SettingsSection, useAction, WarnTag } from '../ui';

/**
 * How to start the agent with a token: by its environment, which no process
 * list shows. The addresses it may reach are the ones it said it allows, or
 * a gap to fill in.
 */
export function agentCommand(token: string, allow: readonly string[] = []): string {
  const reach = allow.length ? allow.join(',') : t('agents.allowPlaceholder');
  return `AGENT_URL=${location.origin} AGENT_TOKEN=${token} AGENT_ALLOW="${reach}" node dist/cli.js agent`;
}

/**
 * The team's database agents (FUE-11): programs the team runs in a network
 * the platform cannot reach, which call out to it for the queries of the
 * connections that go through them. The token is shown once, with how to
 * start the agent.
 */
export function AgentsPanel({ team, agents, reload }: { team: string; agents: DatabaseAgent[]; reload: () => Promise<void> | void }) {
  const uid = useId();
  const action = useAction();
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<{ name: string; token: string; allow: string[] } | null>(null);

  const add = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const created = await admin.createAgent(team, name.trim());
      setShown({ name: created.name, token: created.token, allow: [] });
      setName('');
      setAdding(false);
      await reload();
    });
  };
  const rotate = async (a: DatabaseAgent) => {
    if (!(await confirmAction(t('agents.confirmRotate', { name: a.name }), { danger: true, confirm: t('agents.rotate') }))) return;
    void action.run(async () => {
      const r = await admin.rotateAgentToken(team, a.name);
      setShown({ name: r.name, token: r.token, allow: a.allow });
      await reload();
    });
  };
  const remove = async (a: DatabaseAgent) => {
    if (!(await confirmAction(t('agents.confirmDelete', { name: a.name }), { danger: true, confirm: t('common.delete') }))) return;
    void action.run(async () => {
      await admin.deleteAgent(team, a.name);
      if (shown?.name === a.name) setShown(null);
      await reload();
    });
  };

  return (
    <SettingsSection
      wide
      title={plural(agents.length, 'sec.agents.one', 'sec.agents.other')}
      description={t('sec.agents.desc')}
      info={t('agents.intro')}
      action={
        adding ? undefined : (
          <button type="button" className="btn btn-small btn-primary" onClick={() => setAdding(true)}>
            {t('agents.add')}
          </button>
        )
      }
    >
      {agents.length === 0 && !adding && !shown && (
        <div className="set-row">
          <p className="muted">{t('sec.agents.none')}</p>
        </div>
      )}
      {agents.length > 0 && (
        <ListTable
          label={plural(agents.length, 'sec.agents.one', 'sec.agents.other')}
          rows={agents}
          rowKey={(a) => a.name}
          columns={[
            {
              key: 'agent',
              kind: 'name',
              width: 'minmax(160px, 0.8fr)',
              title: t('agents.col.agent'),
              cell: (a) => (
                <span className="lt-title">
                  {a.name}
                  {a.online ? <span className="tag good">{t('agents.online')}</span> : <WarnTag>{t('agents.offline')}</WarnTag>}
                </span>
              ),
            },
            {
              key: 'seen',
              kind: 'text',
              width: 'minmax(0, 1.2fr)',
              title: t('agents.col.seen'),
              cell: (a) =>
                `${a.last_seen_at ? t('agents.seen', { when: relativeTime(a.last_seen_at) }) : t('agents.neverSeen')}${a.host ? ` · ${t('agents.on', { host: a.host })}` : ''}${a.version ? ` · ${a.version}` : ''}`,
            },
            {
              key: 'reach',
              kind: 'text',
              width: 'minmax(0, 1.2fr)',
              title: t('agents.col.reach'),
              cell: (a) => (
                <>
                  {a.allow.length > 0 && <span className="lt-line">{t('agents.reaches', { list: a.allow.join(', ') })}</span>}
                  <span className="lt-line">{a.connections.length ? t('agents.used', { list: a.connections.join(', ') }) : t('agents.unused')}</span>
                </>
              ),
            },
            {
              key: 'actions',
              kind: 'controls',
              width: 'max-content',
              title: t('common.actions'),
              quietTitle: true,
              cell: (a) => (
                <>
                  <button type="button" className="btn btn-small" disabled={action.busy} onClick={() => void rotate(a)}>
                    <Icon icon={RefreshCw} />
                    {t('agents.rotate')}
                  </button>
                  {/* In use, it cannot go: the reason in words, instead of a button that cannot be reached. */}
                  {a.connections.length > 0 ? (
                    <span className="muted small lt-note">{t('agents.inUse')}</span>
                  ) : (
                    <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} aria-label={t('agents.deleteNamed', { name: a.name })} onClick={() => void remove(a)}>
                      <Icon icon={Trash2} />
                    </button>
                  )}
                </>
              ),
            },
          ]}
        />
      )}
      {shown && (
        <div className="set-row">
          <div className="set-extra">
            <label className="field">
              <span>{t('agents.token', { name: shown.name })}</span>
              <input readOnly value={shown.token} onFocus={(e) => e.target.select()} aria-describedby={`${uid}-agent-once`} />
            </label>
            <div className="row">
              <CopyButton text={shown.token} />
              <button type="button" className="btn btn-small btn-ghost" onClick={() => setShown(null)}>
                {t('share.createdDone')}
              </button>
            </div>
            <span className="muted small" id={`${uid}-agent-once`}>
              {t('share.once')}
            </span>
            <p className="small">{t('agents.howToRun')}</p>
            <pre className="agent-command">{agentCommand(shown.token, shown.allow)}</pre>
            <p className="muted small">{t('agents.howToRunHint')}</p>
          </div>
        </div>
      )}
      {adding && (
        <div className="set-row">
          <form className="set-extra row" onSubmit={add}>
            <label className="field">
              <span>{t('agents.name')}</span>
              <input required autoFocus pattern="[a-z0-9][a-z0-9_\-]{0,47}" placeholder="office" value={name} onChange={(e) => setName(e.target.value)} aria-describedby={`${uid}-agent-name-hint`} />
            </label>
            <button type="submit" className="btn btn-primary field-button" disabled={action.busy}>
              <Icon icon={KeyRound} />
              {t('agents.create')}
            </button>
            <button type="button" className="btn btn-ghost field-button" onClick={() => setAdding(false)}>
              {t('common.cancel')}
            </button>
            <p id={`${uid}-agent-name-hint`} className="muted small full">
              {t('agents.nameHint')}
            </p>
          </form>
        </div>
      )}
      {action.error && (
        <div className="set-row">
          <ErrorText>{action.error}</ErrorText>
        </div>
      )}
    </SettingsSection>
  );
}
