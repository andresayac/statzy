import { useId, useState, type FormEvent } from 'react';
import { Hash, Pencil, Send, Trash2, TriangleAlert, Webhook } from 'lucide-react';
import { admin, type ChannelKind, type TeamChannel } from '../api';
import { plural, relativeTime, t } from '../i18n';
import { CopyButton, Dialog, ErrorText, Icon, ListTable, LoadFailed, Notice, PageLoading, SettingsSection, useAction, useLoad } from '../ui';

const KINDS: ChannelKind[] = ['slack', 'teams', 'webhook'];

/**
 * A team's channels outside the platform: Slack, Microsoft Teams (a Workflows
 * webhook) or any address that takes a signed post. Deliveries and alerts can
 * be posted there too, with their key figures and a link, never their files.
 * Their addresses are secrets: kept sealed, shown as their host only. Its
 * organization turns them on.
 */
export function Channels({ team }: { team: string }) {
  const { data, error, reload } = useLoad(() => admin.channels(team), [team]);
  const action = useAction();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ChannelKind>('slack');
  const [url, setUrl] = useState('');
  /** A webhook's signing key, shown once after it is made. */
  const [key, setKey] = useState<{ name: string; key: string } | null>(null);
  const [tested, setTested] = useState<{ id: string; ok: boolean; error?: string | null } | null>(null);
  const [editing, setEditing] = useState<TeamChannel | null>(null);
  if (!data) return error ? <LoadFailed error={error} retry={reload} /> : <PageLoading />;

  const add = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const made = await admin.createChannel(team, { name: name.trim(), kind, url: url.trim() });
      setName('');
      setUrl('');
      setKey(made.signing_key ? { name: made.name, key: made.signing_key } : null);
      await reload();
    });
  };
  const test = (c: TeamChannel) =>
    void action.run(async () => {
      setTested({ id: c.id, ...(await admin.testChannel(team, c.id)) });
      await reload();
    });
  const remove = (c: TeamChannel) => {
    void action.confirmRun(t('channels.deleteConfirm', { name: c.name }), { danger: true, confirm: t('common.delete') }, async () => {
      await admin.deleteChannel(team, c.id);
      await reload();
    });
  };

  return (
    <SettingsSection wide title={plural(data.channels.length, 'channels.total.one', 'channels.total.other')} description={t('channels.intro')}>
      {!data.allowed && (
        <div className="set-row">
          <Notice tone="warn" live={false}>
            {t('channels.notAllowed')}
          </Notice>
        </div>
      )}
      <ErrorText>{action.error}</ErrorText>
      {key && (
        <div className="set-row">
          <Notice tone="good" onClose={() => setKey(null)}>
            <p>{t('channels.keyOnce', { name: key.name })}</p>
            <p className="row">
              <code className="ellipsis">{key.key}</code>
              <CopyButton text={key.key} />
            </p>
          </Notice>
        </div>
      )}
      {data.channels.length > 0 && (
        <ListTable
          label={t('team.tab.channels')}
          rows={data.channels}
          rowKey={(c) => c.id}
          columns={[
            {
              key: 'name',
              kind: 'name',
              width: 'minmax(180px, 1.2fr)',
              title: t('channels.col.name'),
              cell: (c) => (
                <>
                  <span className="lt-title">
                    <Icon icon={c.kind === 'webhook' ? Webhook : Hash} />
                    {c.name}
                  </span>
                  <span className="lt-sub">
                    {t(`channels.kind.${c.kind}`)} · {c.host}
                  </span>
                </>
              ),
            },
            {
              key: 'state',
              kind: 'text',
              width: 'minmax(0, 1.4fr)',
              title: t('channels.col.state'),
              cell: (c) =>
                tested?.id === c.id ? (
                  tested.ok ? (
                    t('channels.testOk')
                  ) : (
                    <span className="small warn-text">
                      <Icon icon={TriangleAlert} />
                      {t('channels.testFailed', { error: tested.error ?? '' })}
                    </span>
                  )
                ) : c.last_error ? (
                  <span className="small warn-text">
                    <Icon icon={TriangleAlert} />
                    {t('channels.lastError', { error: c.last_error })}
                  </span>
                ) : c.last_ok_at ? (
                  t('channels.lastOk', { when: relativeTime(c.last_ok_at) })
                ) : (
                  t('channels.notYet')
                ),
            },
            {
              key: 'actions',
              kind: 'controls',
              width: 'max-content',
              title: t('common.actions'),
              quietTitle: true,
              cell: (c) => (
                <>
                  <button type="button" className="btn btn-small btn-ghost" disabled={action.busy || !data.allowed} onClick={() => test(c)}>
                    <Icon icon={Send} />
                    {t('channels.test')}
                  </button>
                  <button type="button" className="btn btn-small btn-ghost" disabled={action.busy || !data.allowed} aria-label={`${t('channels.edit')} ${c.name}`} title={t('channels.edit')} onClick={() => setEditing(c)}>
                    <Icon icon={Pencil} />
                  </button>
                  <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} aria-label={`${t('common.delete')} ${c.name}`} onClick={() => void remove(c)}>
                    <Icon icon={Trash2} />
                  </button>
                </>
              ),
            },
          ]}
        />
      )}
      {data.allowed && (
        <form className="set-row row channel-form" onSubmit={add}>
          <label className="field">
            <span>{t('channels.col.name')}</span>
            <input value={name} required maxLength={60} placeholder={t('channels.namePlaceholder')} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>{t('channels.kind')}</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as ChannelKind)}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`channels.kind.${k}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="field grow">
            <span>{t('channels.url')}</span>
            <input value={url} required type="url" placeholder={t(`channels.url.${kind}`)} onChange={(e) => setUrl(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-primary field-button" disabled={action.busy || !name.trim() || !url.trim()}>
            {t('channels.add')}
          </button>
        </form>
      )}
      {editing && (
        <EditChannel
          team={team}
          channel={editing}
          onClose={() => setEditing(null)}
          onSaved={async (made) => {
            setEditing(null);
            setTested(null);
            setKey(made.signing_key ? { name: made.name, key: made.signing_key } : null);
            await reload();
          }}
        />
      )}
    </SettingsSection>
  );
}

/** A channel's new name, a new address (its old one is not shown again), and for a webhook a new signing key. */
function EditChannel({ team, channel, onClose, onSaved }: { team: string; channel: TeamChannel; onClose: () => void; onSaved: (made: { name: string; signing_key?: string }) => Promise<void> }) {
  const uid = useId();
  const action = useAction();
  const [name, setName] = useState(channel.name);
  const [url, setUrl] = useState('');
  const [newKey, setNewKey] = useState(false);
  const save = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const made = await admin.updateChannel(team, channel.id, { name: name.trim(), ...(url.trim() ? { url: url.trim() } : {}), ...(newKey ? { new_key: true } : {}) });
      await onSaved(made);
    });
  };
  return (
    <Dialog onClose={onClose} labelledBy={`${uid}-title`}>
      <form onSubmit={save}>
        <div className="modal-head">
          <h2 id={`${uid}-title`}>{t('channels.editTitle', { name: channel.name })}</h2>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
        <div className="modal-body stack">
          <ErrorText>{action.error}</ErrorText>
          <label className="field">
            <span>{t('channels.col.name')}</span>
            <input value={name} required maxLength={60} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>{t('channels.newUrl')}</span>
            <input value={url} type="url" placeholder={t(`channels.url.${channel.kind}`)} aria-describedby={`${uid}-url-hint`} onChange={(e) => setUrl(e.target.value)} />
          </label>
          <p id={`${uid}-url-hint`} className="muted small">
            {t('channels.newUrlHint', { host: channel.host })}
          </p>
          {channel.kind === 'webhook' && (
            <label className="check">
              <input type="checkbox" checked={newKey} onChange={(e) => setNewKey(e.target.checked)} />
              <span>{t('channels.newKey')}</span>
            </label>
          )}
          <div className="row">
            <button type="submit" className="btn btn-primary" disabled={action.busy || !name.trim()}>
              {t('common.save')}
            </button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
