import { useState, type FormEvent } from 'react';
import { BadgeCheck, Clock, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { admin, type OrgDomain } from '../api';
import { t } from '../i18n';
import { confirmAction, CopyButton, ErrorText, formatDay, Icon, SectionIntro, useAction } from '../ui';

/**
 * The organization's email domains. It shows each one is its own with a TXT
 * record at the domain's DNS provider; an installation admin may also accept
 * one by hand. Single sign-on, and the directory with it, work only within
 * verified domains.
 */
export function DomainsSetting(props: { org: string; domains: OrgDomain[]; canByHand: boolean; reload: () => Promise<void> | void }) {
  const action = useAction();
  const [text, setText] = useState('');

  const add = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await admin.addDomain(props.org, text);
      setText('');
      await props.reload();
    });
  };
  const verify = (domain: string, byHand = false) =>
    void action.run(async () => {
      await admin.verifyDomain(props.org, domain, byHand);
      await props.reload();
    });
  const byHand = async (domain: string) => {
    if (!(await confirmAction(t('domains.confirmByHand', { domain }), { confirm: t('domains.byHand') }))) return;
    verify(domain, true);
  };
  const remove = async (domain: string) => {
    if (!(await confirmAction(t('domains.confirmRemove', { domain }), { danger: true, confirm: t('domains.remove') }))) return;
    void action.run(async () => {
      await admin.removeDomain(props.org, domain);
      await props.reload();
    });
  };

  return (
    <div className="panel stack">
      <h2>{t('domains.title')}</h2>
      <SectionIntro text={t('domains.intro')} />
      {props.domains.length === 0 && <p className="muted">{t('domains.none')}</p>}
      {props.domains.map((d) => (
        <div key={d.domain} className="domain-item stack-tight">
          <div className="row">
            <strong>{d.domain}</strong>
            {d.verified ? (
              <span className="tag good">
                <Icon icon={BadgeCheck} />
                {t('domains.verified')}
              </span>
            ) : (
              <span className="tag warn">
                <Icon icon={Clock} />
                {t('domains.waiting')}
              </span>
            )}
          </div>
          {d.verified && d.method && (
            <span className="muted small">
              {d.method === 'earlier'
                ? t('domains.method.earlier')
                : t(d.method === 'dns' ? 'domains.method.dns' : 'domains.method.admin', { date: d.verified_at ? formatDay(d.verified_at) : '' })}
            </span>
          )}
          {d.record && (
            <>
              <span className="muted small">{t('domains.recordIntro')}</span>
              <dl className="sso-facts">
                <dt>{t('domains.recordType')}</dt>
                <dd>
                  <code>{d.record.type}</code>
                </dd>
                <dt>{t('domains.recordName')}</dt>
                <dd>
                  <code>{d.record.name}</code> <span className="muted small">{t('domains.recordNameHint')}</span>
                </dd>
                <dt>{t('domains.recordValue')}</dt>
                <dd className="row">
                  <code>{d.record.value}</code>
                  <CopyButton text={d.record.value} />
                </dd>
              </dl>
            </>
          )}
          <div className="row">
            {!d.verified && (
              <button type="button" className="btn btn-small btn-primary" disabled={action.busy} onClick={() => verify(d.domain)}>
                <Icon icon={RefreshCw} />
                {t('domains.check')}
              </button>
            )}
            {!d.verified && props.canByHand && (
              <button type="button" className="btn btn-small" disabled={action.busy} onClick={() => void byHand(d.domain)}>
                {t('domains.byHand')}
              </button>
            )}
            <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} onClick={() => void remove(d.domain)}>
              <Icon icon={Trash2} />
              {t('domains.remove')}
            </button>
          </div>
        </div>
      ))}
      <form className="row" onSubmit={add}>
        <label className="field inline">
          <span>{t('domains.label')}</span>
          <input value={text} required spellCheck={false} autoCapitalize="none" placeholder="example.com" onChange={(e) => setText(e.target.value)} />
        </label>
        <button type="submit" className="btn btn-small" disabled={action.busy || !text.trim()}>
          <Icon icon={Plus} />
          {t('domains.add')}
        </button>
      </form>
      <ErrorText>{action.error}</ErrorText>
    </div>
  );
}
