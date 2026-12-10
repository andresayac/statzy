import { useState, type FormEvent, useId } from 'react';
import { Pencil, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import { admin, type Role, type ServiceProvider, type SsoInput, type SsoProtocol, type SsoRule, type SsoSettings } from '../api';
import { t, type MessageKey } from '../i18n';
import { confirmAction, CopyButton, ErrorText, formatDay, Icon, SettingRow, useAction } from '../ui';

const ROLES: Role[] = ['lead', 'editor', 'viewer'];
/** A certificate this close to its end is said to be ending, so the provider's new one is added in time. */
const ENDING_DAYS = 30;
/** How a SAML provider is given: the address of its metadata, its metadata pasted, or its three values by hand. */
type SamlSource = 'url' | 'xml' | 'hand';

/**
 * The organization's single sign-on: its identity provider (OpenID Connect
 * or SAML 2.0), the email domains that sign in with it, and rules that give
 * teams by the provider's groups. Saving checks that the provider answers.
 */
export function SsoSetting(props: {
  org: string;
  sso: SsoSettings | null;
  redirectUri: string;
  serviceProvider: ServiceProvider;
  teams: { id: string; name: string }[];
  reload: () => Promise<void> | void;
}) {
  const uid = useId();
  const { sso } = props;
  const action = useAction();
  const [editing, setEditing] = useState(false);

  const remove = async () => {
    if (!(await confirmAction(t('sso.confirmRemove'), { danger: true, confirm: t('sso.remove') }))) return;
    void action.run(async () => {
      await admin.removeSso(props.org);
      await props.reload();
    });
  };

  return (
    <SettingRow
      id={`${uid}-sso`}
      plain
      label={t('sec.sso.label')}
      description={sso ? sso.label : t('sec.sso.desc')}
      info={t('sso.intro')}
      control={
        editing ? undefined : sso ? (
          <>
            <span className={`tag${sso.enabled ? ' good' : ''}`}>{sso.enabled ? t('sso.on') : t('sso.off')}</span>
            {sso.required && <span className="tag">{t('sso.requiredTag')}</span>}
            <span className="tag">{t(sso.protocol === 'saml' ? 'sso.protocol.saml' : 'sso.protocol.oidc')}</span>
            <button type="button" className="btn btn-small" disabled={action.busy} onClick={() => setEditing(true)}>
              <Icon icon={Pencil} />
              {t('sso.edit')}
            </button>
            <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} onClick={() => void remove()}>
              <Icon icon={Trash2} />
              {t('sso.remove')}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-small" onClick={() => setEditing(true)}>
            {t('sso.setUp')}
          </button>
        )
      }
    >
      {sso && !editing && (
        <div className="sso-summary">
          <dl className="sso-facts">
            {sso.protocol === 'saml' && sso.saml ? (
              <>
                <dt>{t('sso.saml.entityId')}</dt>
                <dd>
                  <code>{sso.issuer}</code>
                </dd>
                <dt>{t('sso.saml.ssoUrl')}</dt>
                <dd>
                  <code>{sso.saml.sso_url}</code>
                </dd>
                {sso.saml.metadata_url && (
                  <>
                    <dt>{t('sso.saml.metadataUrl')}</dt>
                    <dd>
                      <code>{sso.saml.metadata_url}</code>
                    </dd>
                  </>
                )}
                <dt>{t('sso.saml.certificates')}</dt>
                <dd>
                  <Certificates list={sso.saml.certificates} />
                </dd>
              </>
            ) : (
              <>
                <dt>{t('sso.issuer')}</dt>
                <dd>
                  <code>{sso.issuer}</code>
                </dd>
              </>
            )}
            <dt>{t('sso.domains')}</dt>
            <dd>{sso.domains.join(', ')}</dd>
            <dt>{t('sso.rules')}</dt>
            <dd>
              {sso.rules.length
                ? sso.rules.map((r) => t('sso.ruleText', { group: r.group === '*' ? t('sso.everyone') : r.group, team: props.teams.find((x) => x.id === r.team)?.name ?? r.team, role: t(`role.${r.role}` as MessageKey) })).join(' · ')
                : t('sso.noRules')}
            </dd>
          </dl>
          {sso.protocol === 'saml' && <ServiceProviderFacts sp={props.serviceProvider} />}
        </div>
      )}
      {editing && (
        <SsoForm
          org={props.org}
          sso={sso}
          redirectUri={props.redirectUri}
          serviceProvider={props.serviceProvider}
          teams={props.teams}
          onCancel={() => setEditing(false)}
          onSaved={async () => {
            setEditing(false);
            await props.reload();
          }}
        />
      )}
      <ErrorText>{action.error}</ErrorText>
    </SettingRow>
  );
}

/** The provider's certificates: who each names and until when, with a sign when it ended or ends soon. */
function Certificates({ list }: { list: NonNullable<SsoSettings['saml']>['certificates'] }) {
  return (
    <ul className="sso-certs">
      {list.map((c, i) => {
        const days = Math.floor((new Date(c.valid_to).getTime() - Date.now()) / 86_400_000);
        const when = formatDay(c.valid_to);
        return (
          <li key={i}>
            <span>{c.subject}</span>{' '}
            {c.expired || days < ENDING_DAYS ? (
              <span className="warn-text">
                <Icon icon={TriangleAlert} />
                {c.expired ? t('sso.saml.expired', { date: when }) : t('sso.saml.ending', { date: when })}
              </span>
            ) : (
              <span className="muted">{t('sso.saml.validUntil', { date: when })}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What the platform is for a SAML provider: the values its admin enters there, or the metadata it reads. */
function ServiceProviderFacts({ sp }: { sp: ServiceProvider }) {
  const rows: [MessageKey, string][] = [
    ['sso.sp.entityId', sp.entity_id],
    ['sso.sp.acs', sp.acs_url],
    ['sso.sp.metadata', sp.metadata_url],
  ];
  return (
    <div className="field">
      <span>{t('sso.sp.title')}</span>
      <dl className="sso-facts">
        {rows.map(([label, value]) => (
          <div key={label} className="sso-sp-row">
            <dt>{t(label)}</dt>
            <dd className="row">
              <code className="sso-redirect">{value}</code>
              <CopyButton text={value} />
            </dd>
          </div>
        ))}
      </dl>
      <span className="muted small">{t('sso.sp.hint')}</span>
    </div>
  );
}

function SsoForm(props: {
  org: string;
  sso: SsoSettings | null;
  redirectUri: string;
  serviceProvider: ServiceProvider;
  teams: { id: string; name: string }[];
  onCancel: () => void;
  onSaved: () => Promise<void>;
}) {
  const uid = useId();
  const s = props.sso;
  const action = useAction();
  const saml = s?.protocol === 'saml' ? s.saml : null;
  const [form, setForm] = useState<SsoInput>({
    protocol: s?.protocol ?? 'oidc',
    issuer: s?.protocol === 'oidc' ? s.issuer : '',
    client_id: s?.client_id ?? '',
    client_secret: '',
    metadata_url: saml?.metadata_url ?? '',
    metadata_xml: '',
    entity_id: saml ? (s?.issuer ?? '') : '',
    sso_url: saml?.sso_url ?? '',
    certificate: '',
    label: s?.label ?? '',
    domains: s?.domains.join(', ') ?? '',
    groups_claim: s?.groups_claim ?? 'groups',
    rules: s?.rules ?? [],
    required: s?.required ?? false,
    enabled: s?.enabled ?? true,
  });
  // A provider set up by hand is edited by hand; otherwise from its metadata's address.
  const [source, setSource] = useState<SamlSource>(saml && !saml.metadata_url ? 'hand' : 'url');
  const set = (patch: Partial<SsoInput>) => setForm((f) => ({ ...f, ...patch }));
  const setRule = (i: number, patch: Partial<SsoRule>) => set({ rules: form.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const isSaml = form.protocol === 'saml';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      // Only what the protocol, and the chosen way of giving a SAML provider, use goes.
      const { protocol, label, domains, groups_claim, rules, required, enabled } = form;
      const common = { protocol, label, domains, groups_claim, rules, required, enabled };
      const input: SsoInput = isSaml
        ? {
            ...common,
            issuer: '',
            client_id: '',
            client_secret: '',
            ...(source === 'url' ? { metadata_url: form.metadata_url } : {}),
            ...(source === 'xml' ? { metadata_xml: form.metadata_xml } : {}),
            ...(source === 'hand' ? { entity_id: form.entity_id, sso_url: form.sso_url, certificate: form.certificate } : {}),
          }
        : { ...common, issuer: form.issuer, client_id: form.client_id, client_secret: form.client_secret };
      await admin.saveSso(props.org, input);
      await props.onSaved();
    });
  };

  return (
    <form className="sso-form stack" onSubmit={submit} aria-label={t('sso.title')}>
      <fieldset className="field">
        <legend>{t('sso.protocol')}</legend>
        {(['oidc', 'saml'] as SsoProtocol[]).map((p) => (
          <label key={p} className="check">
            <input type="radio" name="sso-protocol" checked={form.protocol === p} onChange={() => set({ protocol: p })} />
            <span>
              <strong>{t(p === 'saml' ? 'sso.protocol.saml' : 'sso.protocol.oidc')}</strong>
              <span className="muted small"> — {t(p === 'saml' ? 'sso.protocol.samlHint' : 'sso.protocol.oidcHint')}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {isSaml ? (
        <ServiceProviderFacts sp={props.serviceProvider} />
      ) : (
        <div className="field">
          <span>{t('sso.redirect')}</span>
          <div className="row">
            <code className="sso-redirect">{props.redirectUri}</code>
            <CopyButton text={props.redirectUri} />
          </div>
          <span className="muted small">{t('sso.redirectHint')}</span>
        </div>
      )}
      <label className="field">
        <span>{t('sso.label')}</span>
        <input value={form.label} maxLength={40} required onChange={(e) => set({ label: e.target.value })} placeholder={t('sso.labelPlaceholder')} />
      </label>
      {isSaml ? (
        <>
          <fieldset className="field">
            <legend>{t('sso.saml.source')}</legend>
            {(['url', 'xml', 'hand'] as SamlSource[]).map((k) => (
              <label key={k} className="check">
                <input type="radio" name="sso-saml-source" checked={source === k} onChange={() => setSource(k)} />
                <span>{t(`sso.saml.source.${k}` as MessageKey)}</span>
              </label>
            ))}
          </fieldset>
          {source === 'url' && (
            <div className="field">
              <label className="field">
                <span>{t('sso.saml.metadataUrl')}</span>
                <input
                  value={form.metadata_url}
                  required
                  spellCheck={false}
                  aria-describedby={`${uid}-sso-metadata-hint`}
                  onChange={(e) => set({ metadata_url: e.target.value })}
                  placeholder="https://login.microsoftonline.com/<tenant-id>/federationmetadata/2007-06/federationmetadata.xml?appid=<app-id>"
                />
              </label>
              <span id={`${uid}-sso-metadata-hint`} className="muted small">
                {t('sso.saml.metadataUrlHint')}
              </span>
            </div>
          )}
          {source === 'xml' && (
            <label className="field">
              <span>{t('sso.saml.metadataXml')}</span>
              <textarea rows={6} required spellCheck={false} value={form.metadata_xml} onChange={(e) => set({ metadata_xml: e.target.value })} placeholder='<md:EntityDescriptor entityID="…">' />
            </label>
          )}
          {source === 'hand' && (
            <>
              <label className="field">
                <span>{t('sso.saml.entityId')}</span>
                <input value={form.entity_id} required spellCheck={false} onChange={(e) => set({ entity_id: e.target.value })} placeholder="https://sts.windows.net/<tenant-id>/" />
              </label>
              <label className="field">
                <span>{t('sso.saml.ssoUrl')}</span>
                <input value={form.sso_url} required spellCheck={false} onChange={(e) => set({ sso_url: e.target.value })} placeholder="https://login.microsoftonline.com/<tenant-id>/saml2" />
              </label>
              <label className="field">
                <span>{t('sso.saml.certificate')}</span>
                <textarea
                  rows={5}
                  spellCheck={false}
                  required={!saml}
                  value={form.certificate}
                  onChange={(e) => set({ certificate: e.target.value })}
                  placeholder={saml ? t('sso.saml.certificateKept') : '-----BEGIN CERTIFICATE-----'}
                />
              </label>
            </>
          )}
        </>
      ) : (
        <>
          <div className="field">
            <label className="field">
              <span>{t('sso.issuer')}</span>
              <input
                value={form.issuer}
                required
                spellCheck={false}
                aria-describedby={`${uid}-sso-issuer-hint`}
                onChange={(e) => set({ issuer: e.target.value })}
                placeholder="https://login.microsoftonline.com/<tenant-id>/v2.0"
              />
            </label>
            <span id={`${uid}-sso-issuer-hint`} className="muted small">
              {t('sso.issuerHint')}
            </span>
          </div>
          <div className="sso-pair">
            <label className="field">
              <span>{t('sso.clientId')}</span>
              <input value={form.client_id} required spellCheck={false} onChange={(e) => set({ client_id: e.target.value })} />
            </label>
            <label className="field">
              <span>{t('sso.clientSecret')}</span>
              <input
                type="password"
                autoComplete="new-password"
                value={form.client_secret}
                required={!s?.has_secret}
                onChange={(e) => set({ client_secret: e.target.value })}
                placeholder={s?.has_secret ? t('sso.secretKept') : ''}
              />
            </label>
          </div>
        </>
      )}
      <div className="field">
        <label className="field">
          <span>{t('sso.domains')}</span>
          <input
            value={form.domains}
            required
            spellCheck={false}
            autoCapitalize="none"
            aria-describedby={`${uid}-sso-domains-hint`}
            onChange={(e) => set({ domains: e.target.value })}
            placeholder="example.com, example.org"
          />
        </label>
        <span id={`${uid}-sso-domains-hint`} className="muted small">
          {t('sso.domainsHint')}
        </span>
      </div>
      <fieldset className="sso-rules">
        <legend>{t('sso.rules')}</legend>
        <p className="muted small">{t('sso.rulesHint')}</p>
        {form.rules.map((r, i) => (
          <div key={i} className="sso-rule">
            <input aria-label={t('sso.group', { n: i + 1 })} value={r.group} spellCheck={false} onChange={(e) => setRule(i, { group: e.target.value })} placeholder={t('sso.groupPlaceholder')} />
            <select aria-label={t('sso.team', { n: i + 1 })} value={r.team} onChange={(e) => setRule(i, { team: e.target.value })}>
              {props.teams.map((team) => (
                <option key={team.id} value={team.id}>
                  {team.name}
                </option>
              ))}
            </select>
            <select aria-label={t('sso.role', { n: i + 1 })} value={r.role} onChange={(e) => setRule(i, { role: e.target.value as Role })}>
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {t(`role.${role}` as MessageKey)}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-icon btn-ghost btn-small" aria-label={t('sso.removeRule', { n: i + 1 })} onClick={() => set({ rules: form.rules.filter((_, j) => j !== i) })}>
              <Icon icon={X} />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn btn-small"
          disabled={!props.teams.length}
          onClick={() => set({ rules: [...form.rules, { group: '', team: props.teams[0]?.id ?? '', role: 'viewer' }] })}
        >
          <Icon icon={Plus} />
          {t('sso.addRule')}
        </button>
        <div className="field">
          <label className="field inline">
            <span>{t(isSaml ? 'sso.groupsAttribute' : 'sso.groupsClaim')}</span>
            <input value={form.groups_claim} spellCheck={false} aria-describedby={isSaml ? `${uid}-sso-groups-hint` : undefined} onChange={(e) => set({ groups_claim: e.target.value })} />
          </label>
          {isSaml && (
            <span id={`${uid}-sso-groups-hint`} className="muted small">
              {t('sso.groupsAttributeHint')}
            </span>
          )}
        </div>
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        {t('sso.enabled')}
      </label>
      <label className="check">
        <input type="checkbox" checked={form.required} onChange={(e) => set({ required: e.target.checked })} />
        {t('sso.required')}
      </label>
      <ErrorText>{action.error}</ErrorText>
      <div className="row">
        <button type="submit" className="btn btn-primary btn-small" disabled={action.busy}>
          {action.busy ? t('sso.checking') : t('sso.save')}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={props.onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
