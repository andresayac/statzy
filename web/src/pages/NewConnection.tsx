import { useState, type FormEvent, useId } from 'react';
import { admin, installationExtras, type DatabaseAgent } from '../api';
import { localized, t } from '../i18n';
import { ErrorText, Notice, useAction, WarnTag } from '../ui';
import { CONNECTION_KIND_NAMES, connectionKind, type ConnectionKind } from '../../../src/shared/connection-kind';
import { useForm } from '../forms';

/**
 * Connecting a database: the form for a new connection, the databases its
 * credential reaches and its limits. In its own module so the getting-started
 * steps take it without the team's whole settings.
 */

/**
 * The databases to choose from: the ones the credential reaches, and any the team uses that it no longer
 * reaches, marked so, to be unchecked (they cannot be checked again).
 */
/** How the platform reaches a database: itself, or through one of the team's agents. */
export function AgentChoice({ agents, value, onChange }: { agents: DatabaseAgent[]; value: string; onChange: (agent: string) => void }) {
  const uid = useId();
  if (!agents.length && !value) return null;
  return (
    <div className="stack-tight">
      <label className="field">
        <span>{t('team.conn.reachedBy')}</span>
        <select value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={`${uid}-conn-agent-hint`}>
          <option value="">{t('team.conn.direct')}</option>
          {agents.map((a) => (
            <option key={a.name} value={a.name}>
              {t(a.online ? 'team.conn.throughAgent' : 'team.conn.throughAgentOffline', { name: a.name })}
            </option>
          ))}
        </select>
      </label>
      <p id={`${uid}-conn-agent-hint`} className="muted small">
        {t('team.conn.agentHint')}
      </p>
    </div>
  );
}

export function DatabasePicker({
  found,
  chosen,
  onChange,
  kind = 'clickhouse',
}: {
  found: string[];
  chosen: string[];
  onChange: (next: string[]) => void;
  kind?: ConnectionKind;
}) {
  const gone = chosen.filter((d) => !found.includes(d));
  return (
    <fieldset className="check-grid">
      {/* A PostgreSQL connection is to one database: the team chooses among its schemas. */}
      <legend>{t(kind === 'postgres' ? 'team.conn.chooseSchemas' : 'team.conn.choose')}</legend>
      {[...found, ...gone].map((db) => {
        const reachable = found.includes(db);
        return (
          <label key={db} className="check">
            <input
              type="checkbox"
              checked={chosen.includes(db)}
              disabled={!reachable && !chosen.includes(db)}
              onChange={(e) => onChange(e.target.checked ? [...chosen, db] : chosen.filter((d) => d !== db))}
            />
            <span>{db}</span>
            {!reachable && <WarnTag>{t('team.conn.unreachable')}</WarnTag>}
          </label>
        );
      })}
    </fieldset>
  );
}

export type Limits = { timeout_s: string; max_rows: string; max_concurrent: string };

/** A connection's limits: time and rows per query, and how many of its queries run at the same time. */
export function LimitFields({ values, onChange, idPrefix }: { values: Limits; onChange: (key: keyof Limits, value: string) => void; idPrefix: string }) {
  const hint = `${idPrefix}-at-once-hint`;
  return (
    <>
      <div className="row">
        <label className="field">
          <span>{t('team.conn.timeout')}</span>
          <input type="number" min={1} max={600} required value={values.timeout_s} onChange={(e) => onChange('timeout_s', e.target.value)} />
        </label>
        <label className="field">
          <span>{t('team.conn.rows')}</span>
          <input type="number" min={1} max={1000000} required value={values.max_rows} onChange={(e) => onChange('max_rows', e.target.value)} />
        </label>
        <label className="field">
          <span>{t('team.conn.atOnce')}</span>
          <input type="number" min={1} max={32} required value={values.max_concurrent} onChange={(e) => onChange('max_concurrent', e.target.value)} aria-describedby={hint} />
        </label>
      </div>
      <p id={hint} className="muted small">
        {t('team.conn.atOnceHint')}
      </p>
    </>
  );
}

export function NewConnection({
  team,
  agents = [],
  onDone,
  onCancel,
}: {
  team: string;
  /** The team's database agents, to reach the database through one. */
  agents?: DatabaseAgent[];
  onDone: (extra: string[]) => Promise<void>;
  onCancel: () => void;
}) {
  const uid = useId();
  // Its tab asks before closing while something is typed and not saved.
  const { values: form, set: setField, reset } = useForm({ name: '', url: '', username: '', password: '', agent: '', timeout_s: '60', max_rows: '10000', max_concurrent: '4' });
  // Kinds of database plugins add: told by the address's scheme, some without user or password (a file).
  const { kinds } = installationExtras();
  const kind = connectionKind(form.url, kinds);
  const added = kinds.find((k) => k.kind === kind);
  const credentials = added?.credentials ?? true;
  const [found, setFound] = useState<string[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const action = useAction();
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setField(key, e.target.value);
    if (key === 'url' || key === 'username' || key === 'password' || key === 'agent') setFound(null);
  };

  const check = () =>
    void action.run(async () => {
      const r = await admin.checkConnection(team, { url: form.url, username: form.username, password: form.password, ...(form.agent ? { agent: form.agent } : {}) });
      setFound(r.databases);
      setChosen([]);
    });

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!found) return check();
    void action.run(async () => {
      const r = await admin.createConnection(team, {
        name: form.name,
        url: form.url,
        username: form.username,
        password: form.password,
        ...(form.agent ? { agent: form.agent } : {}),
        databases: chosen,
        timeout_s: Number(form.timeout_s),
        max_rows: Number(form.max_rows),
        max_concurrent: Number(form.max_concurrent),
      });
      reset(form);
      await onDone(r.extra);
    });
  };

  return (
    <form className="panel" onSubmit={save}>
      <h2>{t('team.conn.new')}</h2>
      <div className="row">
        <label className="field">
          <span>{t('team.conn.name')}</span>
          <input
            required
            pattern="[a-z0-9][a-z0-9_\-]{0,47}"
            placeholder="replica"
            value={form.name}
            onChange={set('name')}
            aria-describedby={`${uid}-conn-name-hint`}
          />
        </label>
        <label className="field grow">
          <span>
            {t('team.conn.url')}
            {(form.url.includes('://') || added) && (
              <>
                {' '}
                <span className="tag">{added ? localized(added, 'title') : CONNECTION_KIND_NAMES[kind as ConnectionKind]}</span>
              </>
            )}
          </span>
          <input required placeholder="http://10.0.0.5:8123" value={form.url} onChange={set('url')} aria-describedby={`${uid}-conn-url-hint`} />
        </label>
      </div>
      <p id={`${uid}-conn-name-hint`} className="muted small">
        {t('team.conn.nameHint')}
      </p>
      <p id={`${uid}-conn-url-hint`} className="muted small">
        {t('team.conn.urlHint')}
        {kinds.map((k) => (
          <span key={k.kind}>
            {' · '}
            {localized(k, 'title')}: {k.example}
          </span>
        ))}
      </p>
      {added && <p className="muted small">{localized(added, 'description')}</p>}
      {/* A plugin's kind on a server (SQL Server) can be reached through an agent; a file cannot. */}
      {(!added || added.port) && <AgentChoice agents={agents} value={form.agent} onChange={(agent) => set('agent')({ target: { value: agent } })} />}
      {credentials && (
        <div className="row">
          <label className="field grow">
            <span>{t('team.conn.user')}</span>
            <input required autoComplete="off" value={form.username} onChange={set('username')} />
          </label>
          <label className="field grow">
            <span>{t('team.conn.password')}</span>
            <input type="password" required autoComplete="new-password" value={form.password} onChange={set('password')} />
          </label>
        </div>
      )}
      {found && (
        <>
          <p className="muted small">{t(kind === 'postgres' ? 'team.conn.reachesSchemas' : 'team.conn.reaches', { n: found.length })}</p>
          <DatabasePicker found={found} chosen={chosen} onChange={setChosen} kind={kind as ConnectionKind} />
          {chosen.length > 0 && found.length > chosen.length && (
            <Notice tone="warn" live={false}>
              <p>{t('team.conn.extraWarn', { dbs: found.filter((d) => !chosen.includes(d)).join(', ') })}</p>
            </Notice>
          )}
          <LimitFields values={form} onChange={(key, value) => set(key)({ target: { value } })} idPrefix="new-conn" />
        </>
      )}
      <ErrorText>{action.error}</ErrorText>
      <div className="row">
        {found ? (
          <button type="submit" className="btn btn-primary" disabled={action.busy || !chosen.length}>
            {t('team.conn.save')}
          </button>
        ) : (
          <button type="submit" className="btn btn-primary" disabled={action.busy}>
            {action.busy ? t('team.conn.checking') : t(credentials ? 'team.conn.check' : 'team.conn.checkAddress')}
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
