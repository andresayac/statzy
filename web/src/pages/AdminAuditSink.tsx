import { useId, useState, type FormEvent } from 'react';
import { admin } from '../api';
import { relativeTime, t } from '../i18n';
import { CopyButton, ErrorText, Notice, SettingRow, SettingsSection, useAction, useLoad } from '../ui';

/**
 * Where an organization sends its activity log as it grows: an address of its own, which gets each new entry as a
 * signed JSON line (the signing key shown once, when it is set), and how far it got. What it has not taken stays
 * past the retention until it does.
 */
export function AuditSinkSetting({ org }: { org: string }) {
  const uid = useId();
  const { data, reload } = useLoad(() => admin.auditSink(org), [org]);
  const action = useAction();
  const [url, setUrl] = useState('');
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const sink = data?.sink ?? null;

  const save = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const set = await admin.setAuditSink(org, url);
      setKey(set.signing_key);
      setUrl('');
      setEditing(false);
      await reload();
    });
  };
  const remove = () =>
    void action.confirmRun(t('auditSink.removeConfirm', { host: sink?.host ?? '' }), { danger: true, confirm: t('auditSink.remove') }, async () => {
      await admin.removeAuditSink(org);
      setKey(null);
      await reload();
    });

  return (
    <SettingsSection title={t('auditSink.title')} description={t('auditSink.desc')}>
      {sink && !editing && (
        <SettingRow
          id={`${uid}-audit-sink`}
          plain
          label={t('auditSink.to', { host: sink.host })}
          description={[
            sink.waiting ? t('auditSink.waiting', { n: sink.waiting.toLocaleString() }) : t('auditSink.upToDate'),
            sink.last_ok_at ? t('auditSink.lastOk', { when: relativeTime(sink.last_ok_at) }) : '',
          ]
            .filter(Boolean)
            .join(' · ')}
          control={
            <div className="row">
              <button type="button" className="btn btn-small" onClick={() => setEditing(true)}>
                {t('auditSink.replace')}
              </button>
              <button type="button" className="btn btn-small btn-danger" disabled={action.busy} onClick={remove}>
                {t('auditSink.remove')}
              </button>
            </div>
          }
        >
          {sink.last_error && <ErrorText>{t('auditSink.error', { error: sink.last_error })}</ErrorText>}
        </SettingRow>
      )}
      {key && (
        <div className="set-row">
          <Notice tone="good">
            {t('auditSink.key')} <code>{key}</code> <CopyButton text={key} />
          </Notice>
        </div>
      )}
      {(!sink || editing) && (
        <form className="set-row" onSubmit={save}>
          <div className="row">
            <label className="field inline">
              <span>{t('auditSink.url')}</span>
              <input type="url" required value={url} placeholder="https://logs.example.com/statzy" onChange={(e) => setUrl(e.target.value)} />
            </label>
            <button type="submit" className="btn btn-small btn-primary" disabled={action.busy}>
              {t('auditSink.set')}
            </button>
            {editing && (
              <button type="button" className="btn btn-small btn-ghost" onClick={() => setEditing(false)}>
                {t('common.cancel')}
              </button>
            )}
          </div>
          <ErrorText>{action.error}</ErrorText>
        </form>
      )}
    </SettingsSection>
  );
}
