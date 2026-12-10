import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OrgDomain, ScimStatus, SsoSettings } from '../../web/src/api';
import { t } from '../../web/src/i18n';
import { DomainsSetting } from '../../web/src/pages/AdminDomains';
import { keptText, ScimSetting } from '../../web/src/pages/AdminScim';
import { SsoSetting } from '../../web/src/pages/AdminSso';
import { AcceptInvitation } from '../../web/src/pages/Account';
import { Login, ssoErrorText } from '../../web/src/pages/Login';
import { formatDay } from '../../web/src/ui';
import { Fail, fakeServer } from './fake-server';

/** Single sign-on in the web app: the sign-in page and the organization's settings. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('an invitation where single sign-on is the only way in', () => {
  it('asks for a name only, makes the account, and goes to the provider', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign, search: '' });
    const server = fakeServer({
      'GET /api/invitations/tok-1': () => ({
        email: 'nina@acme.com',
        kind: 'team',
        role: 'viewer',
        team: 'Sales',
        organization: 'Acme',
        invited_by: 'Ana',
        expires_at: '2026-12-20T00:00:00Z',
        status: 'open',
        account_exists: false,
        sso_required: true,
        signed_in_as: null,
      }),
      'POST /api/invitations/tok-1/accept': () => ({ ok: true, sso: true }),
      'POST /api/auth/sso/start': () => ({ url: 'https://idp.acme/authorize' }),
    });
    render(<AcceptInvitation token="tok-1" onJoined={async () => undefined} />);
    const user = userEvent.setup({ delay: null });
    expect(await screen.findByText(t('invite.ssoNote', { organization: 'Acme' }))).toBeTruthy();
    // No password to choose.
    expect(screen.queryByLabelText(t('reset.password'))).toBeNull();
    await user.type(screen.getByLabelText(t('invite.name')), 'Nina');
    await user.click(screen.getByRole('button', { name: t('login.sso.discover') }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://idp.acme/authorize'));
    expect(server.to('POST /api/invitations/tok-1/accept')[0]!.body).toEqual({ name: 'Nina' });
    expect(server.to('POST /api/auth/sso/start')[0]!.body).toEqual({ email: 'nina@acme.com' });
  });
});

describe('the sign-in page', () => {
  it('offers the provider by its name, and goes there', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign, search: '' });
    const server = fakeServer({
      'GET /api/auth/options': () => ({ mail: false, locale: 'en-US', sso: { label: 'Company login' } }),
      'POST /api/auth/sso/start': () => ({ url: 'https://idp.example/authorize?x=1' }),
    });
    render(<Login onSignedIn={async () => undefined} />);
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: t('login.sso', { name: 'Company login' }) }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://idp.example/authorize?x=1'));
    // With one provider, the email is not sent: the provider asks for it.
    expect(server.to('POST /api/auth/sso/start')[0]!.body).toEqual({});
  });

  it('asks for the email first where several organizations have one', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign, search: '' });
    const server = fakeServer({
      'GET /api/auth/options': () => ({ mail: false, locale: 'en-US', sso: 'discover' }),
      'POST /api/auth/sso/start': (r) =>
        (r.body as { email?: string }).email === 'ana@acme.com' ? { url: 'https://idp.acme/authorize' } : new Fail(404, 'No organization here signs in x.com with single sign-on.', 'sso.no_provider', { p1: 'x.com' }),
    });
    render(<Login onSignedIn={async () => undefined} />);
    const user = userEvent.setup({ delay: null });
    const button = await screen.findByRole('button', { name: t('login.sso.discover') });
    await user.click(button);
    expect(screen.getByText(t('login.sso.emailFirst'))).toBeTruthy();
    await user.type(screen.getByLabelText(t('login.email')), 'ana@x.com');
    await user.click(button);
    expect(await screen.findByText(/No organization here signs in x.com/)).toBeTruthy();
    await user.clear(screen.getByLabelText(t('login.email')));
    await user.type(screen.getByLabelText(t('login.email')), 'ana@acme.com');
    await user.click(button);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://idp.acme/authorize'));
    expect(server.to('POST /api/auth/sso/start').at(-1)!.body).toEqual({ email: 'ana@acme.com' });
  });

  it('says why a sign-in came back without a session, and forgets it in the address', async () => {
    window.history.replaceState(null, '', '/login?sso=sso.no_team');
    fakeServer({ 'GET /api/auth/options': () => ({ mail: false, locale: 'en-US', sso: null }) });
    render(<Login onSignedIn={async () => undefined} />);
    expect(screen.getByRole('alert').textContent).toContain(t('sso.error.sso.no_team'));
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(screen.queryByRole('button', { name: /single sign-on/i })).toBeNull();
    // A code it does not know (or one sent by hand) says only that it did not work.
    expect(ssoErrorText('<script>')).toBe(t('sso.error.sso.failed'));
    expect(ssoErrorText('constructor')).toBe(t('sso.error.sso.failed'));
  });
});

describe('the organization’s single sign-on', () => {
  const teams = [
    { id: 'spain', name: 'Spain' },
    { id: 'colombia', name: 'Colombia' },
  ];
  const sp = { entity_id: 'https://dash.acme.com/api/auth/sso/saml/metadata', acs_url: 'https://dash.acme.com/api/auth/sso/saml/acs', metadata_url: 'https://dash.acme.com/api/auth/sso/saml/metadata' };
  const saved: SsoSettings = {
    protocol: 'oidc',
    issuer: 'https://login.example.com/tenant/v2.0',
    client_id: 'app',
    has_secret: true,
    label: 'Microsoft',
    domains: ['acme.com'],
    groups_claim: 'groups',
    rules: [{ group: 'sales', team: 'spain', role: 'editor' }],
    required: false,
    enabled: true,
    redirect_uri: 'https://dash.acme.com/api/auth/sso/callback',
    saml: null,
    service_provider: sp,
    updated_at: '2026-12-05T10:00:00Z',
  };

  it('is set up with the redirect URI to register, the provider, the domains and rules by group', async () => {
    const server = fakeServer({ 'PUT /api/admin/orgs/acme/sso': () => saved });
    const reload = vi.fn();
    render(<SsoSetting org="acme" sso={null} redirectUri="https://dash.acme.com/api/auth/sso/callback" serviceProvider={sp} teams={teams} reload={reload} />);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('sso.setUp') }));
    expect(screen.getByText('https://dash.acme.com/api/auth/sso/callback')).toBeTruthy();
    await user.type(screen.getByLabelText(t('sso.label')), 'Microsoft');
    await user.type(screen.getByLabelText(t('sso.issuer')), 'https://login.example.com/tenant/v2.0');
    await user.type(screen.getByLabelText(t('sso.clientId')), 'app');
    await user.type(screen.getByLabelText(t('sso.clientSecret')), 's3cret');
    await user.type(screen.getByLabelText(t('sso.domains')), 'acme.com');
    await user.click(screen.getByRole('button', { name: t('sso.addRule') }));
    await user.type(screen.getByLabelText(t('sso.group', { n: 1 })), '*');
    await user.selectOptions(screen.getByLabelText(t('sso.team', { n: 1 })), 'colombia');
    await user.click(screen.getByLabelText(t('sso.required')));
    await user.click(screen.getByRole('button', { name: t('sso.save') }));
    await waitFor(() => expect(server.to('PUT /api/admin/orgs/acme/sso')).toHaveLength(1));
    expect(server.to('PUT /api/admin/orgs/acme/sso')[0]!.body).toEqual({
      protocol: 'oidc',
      issuer: 'https://login.example.com/tenant/v2.0',
      client_id: 'app',
      client_secret: 's3cret',
      label: 'Microsoft',
      domains: 'acme.com',
      groups_claim: 'groups',
      rules: [{ group: '*', team: 'colombia', role: 'viewer' }],
      required: true,
      enabled: true,
    });
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it('shows what is set up, keeps the secret unless replaced, and says why the provider was refused', async () => {
    const server = fakeServer({
      'PUT /api/admin/orgs/acme/sso': () => new Fail(400, 'The provider names itself https://x, not https://y.', 'sso.issuer_mismatch', { p1: 'https://x', p2: 'https://y' }),
    });
    render(<SsoSetting org="acme" sso={saved} redirectUri={saved.redirect_uri} serviceProvider={sp} teams={teams} reload={vi.fn()} />);
    expect(screen.getByText(t('sso.ruleText', { group: 'sales', team: 'Spain', role: t('role.editor') }))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('sso.edit') }));
    expect((screen.getByLabelText(t('sso.clientSecret')) as HTMLInputElement).placeholder).toBe(t('sso.secretKept'));
    await user.click(screen.getByRole('button', { name: t('sso.save') }));
    expect(await screen.findByText(/names itself https:\/\/x/)).toBeTruthy();
    expect((server.to('PUT /api/admin/orgs/acme/sso')[0]!.body as { client_secret: string }).client_secret).toBe('');
  });

  it('is set up with SAML: the values to give the provider, and the provider from its metadata’s address', async () => {
    const server = fakeServer({ 'PUT /api/admin/orgs/acme/sso': () => saved });
    render(<SsoSetting org="acme" sso={null} redirectUri={saved.redirect_uri} serviceProvider={sp} teams={teams} reload={vi.fn()} />);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('sso.setUp') }));
    await user.click(screen.getByLabelText(new RegExp(`^${t('sso.protocol.saml')}`)));
    // What the provider needs, to copy: no redirect URI, no client secret.
    expect(screen.getAllByText(sp.entity_id)).toHaveLength(2);
    expect(screen.getByText(sp.acs_url)).toBeTruthy();
    expect(screen.queryByLabelText(t('sso.clientSecret'))).toBeNull();
    await user.type(screen.getByLabelText(t('sso.label')), 'ADFS');
    await user.type(screen.getByLabelText(t('sso.saml.metadataUrl')), 'https://adfs.acme.com/FederationMetadata/2007-06/FederationMetadata.xml');
    await user.type(screen.getByLabelText(t('sso.domains')), 'acme.com');
    await user.clear(screen.getByLabelText(t('sso.groupsAttribute')));
    await user.type(screen.getByLabelText(t('sso.groupsAttribute')), 'http://schemas.xmlsoap.org/claims/Group');
    await user.click(screen.getByRole('button', { name: t('sso.save') }));
    await waitFor(() => expect(server.to('PUT /api/admin/orgs/acme/sso')).toHaveLength(1));
    expect(server.to('PUT /api/admin/orgs/acme/sso')[0]!.body).toEqual({
      protocol: 'saml',
      issuer: '',
      client_id: '',
      client_secret: '',
      metadata_url: 'https://adfs.acme.com/FederationMetadata/2007-06/FederationMetadata.xml',
      label: 'ADFS',
      domains: 'acme.com',
      groups_claim: 'http://schemas.xmlsoap.org/claims/Group',
      rules: [],
      required: false,
      enabled: true,
    });
  });

  it('shows a SAML provider’s certificates, with a sign on one that ends soon, and edits it by hand keeping them', async () => {
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const samlSaved: SsoSettings = {
      ...saved,
      protocol: 'saml',
      issuer: 'https://sts.windows.net/tenant/',
      client_id: '',
      has_secret: false,
      saml: { sso_url: 'https://login.microsoftonline.com/tenant/saml2', metadata_url: '', certificates: [{ subject: 'CN=Microsoft Azure Federated SSO Certificate', valid_to: soon, expired: false }] },
    };
    const server = fakeServer({ 'PUT /api/admin/orgs/acme/sso': () => samlSaved });
    render(<SsoSetting org="acme" sso={samlSaved} redirectUri={saved.redirect_uri} serviceProvider={sp} teams={teams} reload={vi.fn()} />);
    expect(screen.getByText('https://sts.windows.net/tenant/')).toBeTruthy();
    const ending = screen.getByText(t('sso.saml.ending', { date: formatDay(soon) }));
    // The orange sign always comes with its icon.
    expect(ending.closest('.warn-text')!.querySelector('svg')).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('sso.edit') }));
    // Set up by hand, it is edited by hand; the certificate is kept unless a new one is pasted.
    expect((screen.getByLabelText(t('sso.saml.entityId')) as HTMLInputElement).value).toBe('https://sts.windows.net/tenant/');
    expect((screen.getByLabelText(t('sso.saml.certificate')) as HTMLTextAreaElement).placeholder).toBe(t('sso.saml.certificateKept'));
    await user.click(screen.getByRole('button', { name: t('sso.save') }));
    await waitFor(() => expect(server.to('PUT /api/admin/orgs/acme/sso')).toHaveLength(1));
    expect(server.to('PUT /api/admin/orgs/acme/sso')[0]!.body).toMatchObject({
      protocol: 'saml',
      entity_id: 'https://sts.windows.net/tenant/',
      sso_url: 'https://login.microsoftonline.com/tenant/saml2',
      certificate: '',
    });
  });
});

describe('the organization’s email domains', () => {
  const waiting: OrgDomain = { domain: 'acme.com', verified: false, verified_at: null, method: null, record: { type: 'TXT', name: 'acme.com', value: 'statzy-domain-verification=abc123' } };
  const verified: OrgDomain = { domain: 'acme.org', verified: true, verified_at: '2026-12-05T10:00:00Z', method: 'dns', record: null };

  it('adds a domain, shows the TXT record to add, and checks it', async () => {
    const server = fakeServer({
      'POST /api/admin/orgs/acme/domains': () => waiting,
      'POST /api/admin/orgs/acme/domains/acme.com/verify': () => new Fail(400, 'The TXT record of acme.com was not found.', 'domain.record_missing', { p1: 'acme.com', p2: 'x' }),
    });
    const reload = vi.fn();
    const { rerender } = render(<DomainsSetting org="acme" domains={[]} canByHand={false} reload={reload} />);
    expect(screen.getByText(t('domains.none'))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    await user.type(screen.getByLabelText(t('domains.label')), 'acme.com');
    await user.click(screen.getByRole('button', { name: t('domains.add') }));
    await waitFor(() => expect(server.to('POST /api/admin/orgs/acme/domains')[0]!.body).toEqual({ domain: 'acme.com' }));
    expect(reload).toHaveBeenCalled();

    rerender(<DomainsSetting org="acme" domains={[waiting, verified]} canByHand={false} reload={reload} />);
    expect(screen.getByText('statzy-domain-verification=abc123')).toBeTruthy();
    expect(screen.getByText(t('domains.waiting'))).toBeTruthy();
    expect(screen.getByText(t('domains.method.dns', { date: formatDay('2026-12-05T10:00:00Z') }))).toBeTruthy();
    // Accepting without DNS is an installation admin's.
    expect(screen.queryByRole('button', { name: t('domains.byHand') })).toBeNull();
    await user.click(screen.getByRole('button', { name: t('domains.check') }));
    expect(await screen.findByText(/The TXT record of acme.com was not found/)).toBeTruthy();
  });

  it('lets an installation admin accept one by hand, after asking', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const server = fakeServer({ 'POST /api/admin/orgs/acme/domains/acme.com/verify': () => ({ ...waiting, verified: true, method: 'admin', record: null }) });
    render(<DomainsSetting org="acme" domains={[waiting]} canByHand reload={vi.fn()} />);
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: t('domains.byHand') }));
    expect(window.confirm).toHaveBeenCalledWith(t('domains.confirmByHand', { domain: 'acme.com' }));
    await waitFor(() => expect(server.to('POST /api/admin/orgs/acme/domains/acme.com/verify')[0]!.body).toEqual({ by_hand: true }));
  });
});

describe('the organization’s directory sync', () => {
  const status: ScimStatus = { url: 'https://dash.acme.com/scim/v2', token: null, people: { active: 0, inactive: 0 }, groups: 0, ready: true };

  it('asks for single sign-on first, in one line and nothing else', () => {
    render(<ScimSetting org="acme" scim={{ ...status, ready: false }} reload={vi.fn()} />);
    expect(screen.getByText(t('scim.needsSso'))).toBeTruthy();
    // Nothing to do yet: no token to make, no address to copy.
    expect(screen.queryByRole('button', { name: t('scim.create') })).toBeNull();
    expect(screen.queryByText('https://dash.acme.com/scim/v2')).toBeNull();
  });

  it('creates a token and shows it once, with the address to paste in the directory', async () => {
    const server = fakeServer({ 'POST /api/admin/orgs/acme/scim-token': () => ({ token: 'scim_abcdefghijklmnop', prefix: 'scim_abcdefg' }) });
    const reload = vi.fn();
    render(<ScimSetting org="acme" scim={status} reload={reload} />);
    expect(screen.getByText('https://dash.acme.com/scim/v2')).toBeTruthy();
    expect(screen.getByText(t('scim.noToken'))).toBeTruthy();
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('scim.create') }));
    await waitFor(() => expect(server.to('POST /api/admin/orgs/acme/scim-token')).toHaveLength(1));
    expect(((await screen.findByLabelText(t('scim.created'))) as HTMLInputElement).value).toBe('scim_abcdefghijklmnop');
    expect(reload).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: t('share.createdDone') }));
    expect(screen.queryByLabelText(t('scim.created'))).toBeNull();
  });

  it('asks before replacing or removing the token the directory uses', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const server = fakeServer({ 'DELETE /api/admin/orgs/acme/scim-token': () => ({ ok: true }) });
    const withToken: ScimStatus = { ...status, token: { prefix: 'scim_abcdefg', created_at: '2026-12-05T10:00:00Z', last_used_at: null }, people: { active: 12, inactive: 2 }, groups: 3 };
    render(<ScimSetting org="acme" scim={withToken} reload={vi.fn()} />);
    expect(screen.getByText('12 active people · 2 deactivated · 3 groups')).toBeTruthy();
    expect(keptText({ people: { active: 1, inactive: 0 }, groups: 1 })).toBe('1 active person · 0 deactivated · 1 group');
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: t('scim.rotate') }));
    expect(confirm).toHaveBeenCalledWith(t('scim.confirmRotate'));
    confirm.mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: t('scim.remove') }));
    await waitFor(() => expect(server.to('DELETE /api/admin/orgs/acme/scim-token')).toHaveLength(1));
  });
});
