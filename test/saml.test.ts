import { generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import type { Profile } from '@node-saml/node-saml';
import { addOrganizationAdmin } from '../src/access.js';
import { createApp } from '../src/app.js';
import { claimedIssuer, readCertificates, readIdpMetadata, samlPersonOf } from '../src/saml.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { SamlIdp, selfSigned, type Answer } from './support/saml-idp.js';

/** Single sign-on with SAML 2.0 (AUT-4), against a provider made here that signs its own answers. */

const ORIGIN = 'http://localhost';
const PUBLIC = 'http://127.0.0.1:4000';
const SP_ENTITY = `${PUBLIC}/api/auth/sso/saml/metadata`;
const ACS = `${PUBLIC}/api/auth/sso/saml/acs`;

let world: World;
let app: Hono;
let idp: SamlIdp;
let metadataServer: Server;
let metadataUrl = '';

/** A browser: its cookies kept between requests. */
class Browser {
  cookies = new Map<string, string>();
  async req(method: string, path: string, body?: unknown, o: { form?: Record<string, string>; origin?: string } = {}) {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        host: 'localhost',
        ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...(method !== 'GET' ? { origin: o.origin ?? ORIGIN } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(o.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(o.form ? { body: new URLSearchParams(o.form).toString() } : {}),
    });
    for (const set of res.headers.getSetCookie()) {
      const [pair] = set.split(';');
      const [k, ...v] = pair!.split('=');
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(set)) this.cookies.delete(k!);
      else this.cookies.set(k!, v.join('='));
    }
    const text = await res.text();
    let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json, text, location: res.headers.get('location') ?? '', type: res.headers.get('content-type') ?? '' };
  }
}

/** The provider posting its answer to the platform, from its own site: it carries none of the browser's cookies. */
const post = (form: Record<string, string>) => new Browser().req('POST', '/api/auth/sso/saml/acs', undefined, { form, origin: 'https://idp.example' });

let admin: Browser;

/** Starts a sign-in in a browser, has the provider answer, and comes back to finish it in that browser (or another). */
async function signIn(answer: Partial<Answer> & { nameId: string }, o: { browser?: Browser; email?: string; otherBrowser?: boolean; answerTo?: string } = {}) {
  const b = o.browser ?? new Browser();
  const start = await b.req('POST', '/api/auth/sso/start', o.email ? { email: o.email } : {});
  expect(start.status).toBe(200);
  const request = SamlIdp.request(start.json.url);
  const response = idp.answer({ inResponseTo: o.answerTo ?? request.id, audience: SP_ENTITY, acs: ACS, ...answer });
  const posted = await post({ SAMLResponse: response, RelayState: request.relayState });
  if (!posted.location.startsWith('/api/auth/sso/saml/finish')) return { browser: b, request, posted, back: posted, response };
  const finisher = o.otherBrowser ? new Browser() : b;
  const back = await finisher.req('GET', posted.location);
  return { browser: finisher, request, posted, back, response };
}

const config = (over: Record<string, unknown> = {}) => ({
  protocol: 'saml',
  metadata_xml: idp.metadata(),
  label: 'Company login',
  domains: 'demo.com',
  groups_claim: 'groups',
  rules: [
    { group: 'sales-spain', team: 'spain', role: 'editor' },
    { group: 'colombia', team: 'colombia', role: 'viewer' },
  ],
  required: false,
  enabled: true,
  ...over,
});

beforeAll(async () => {
  world = await buildWorld();
  idp = new SamlIdp();
  metadataServer = createServer((req, res) => {
    if (req.url === '/metadata') {
      res.writeHead(200, { 'content-type': 'application/samlmetadata+xml' });
      res.end(idp.metadata());
    } else if (req.url === '/huge') {
      // Larger than any provider's, without saying so.
      res.writeHead(200, { 'content-type': 'application/samlmetadata+xml' });
      res.end(idp.metadata() + '<!--' + 'x'.repeat(1_100_000) + '-->');
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => metadataServer.listen(0, '127.0.0.1', resolve));
  metadataUrl = `http://127.0.0.1:${(metadataServer.address() as AddressInfo).port}/metadata`;
  // The world's public address is PUBLIC.
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
  // demo.com is the organization's (sso.test.ts shows how a domain is verified).
  await world.db.query("INSERT INTO organization_domains (organization_id, domain, token, verified_at, method) SELECT id, 'demo.com', 'x', now(), 'admin' FROM organizations WHERE slug = 'demo'");
  admin = new Browser();
  await admin.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
});

afterAll(async () => {
  await new Promise<void>((resolve) => metadataServer?.close(() => resolve()));
  await world?.db.close();
});

describe('setting up SAML', () => {
  it('reads the provider from its metadata (by address or pasted), or from its entity id, address and certificate', async () => {
    const byUrl = await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ metadata_xml: '', metadata_url: metadataUrl }));
    expect(byUrl.status).toBe(200);
    expect(byUrl.json).toMatchObject({
      protocol: 'saml',
      issuer: idp.entityId,
      has_secret: false,
      saml: { sso_url: idp.ssoUrl, metadata_url: metadataUrl, certificates: [{ subject: 'CN=Test IdP', expired: false }] },
      service_provider: { entity_id: SP_ENTITY, acs_url: ACS, metadata_url: SP_ENTITY },
    });
    const byHand = await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ metadata_xml: '', entity_id: idp.entityId, sso_url: idp.ssoUrl, certificate: idp.certificate }));
    expect(byHand.json).toMatchObject({ issuer: idp.entityId, saml: { sso_url: idp.ssoUrl, metadata_url: '' } });
    // Saved again by hand without the certificate: it keeps the one it has.
    const kept = await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ metadata_xml: '', entity_id: idp.entityId, sso_url: idp.ssoUrl, certificate: '', label: 'Kept' }));
    expect(kept.json).toMatchObject({ label: 'Kept', saml: { certificates: [{ subject: 'CN=Test IdP' }] } });
    expect((await admin.req('PUT', '/api/admin/orgs/demo/sso', config())).json).toMatchObject({ saml: { sso_url: idp.ssoUrl } });
    const org = await admin.req('GET', '/api/admin/orgs/demo');
    expect(org.json.sso).toMatchObject({ protocol: 'saml', label: 'Company login' });
  });

  it('says what is wrong with a provider it cannot use', async () => {
    const code = async (over: Record<string, unknown>) => (await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ metadata_xml: '', ...over }))).json.code;
    expect(await code({ metadata_xml: '<html>not metadata</html>' })).toBe('sso.saml_metadata');
    expect(await code({ metadata_xml: idp.metadata({ withoutRedirect: true }) })).toBe('sso.saml_metadata');
    expect(await code({ metadata_url: metadataUrl.replace('/metadata', '/huge') })).toBe('sso.saml_metadata');
    expect(await code({ metadata_xml: `<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>${idp.metadata()}` })).toBe('sso.saml_metadata');
    expect(await code({ metadata_url: 'http://127.0.0.1:1/metadata' })).toBe('sso.unreachable');
    expect(await code({ metadata_url: 'http://idp.internal/metadata' })).toBe('sso.saml_bad_url');
    expect(await code({ entity_id: idp.entityId, sso_url: idp.ssoUrl, certificate: 'not a certificate' })).toBe('sso.saml_certificate');
    expect(await code({ entity_id: idp.entityId, sso_url: 'ftp://idp.example/sso', certificate: idp.certificate })).toBe('sso.saml_bad_url');
    expect(await code({ entity_id: '', sso_url: idp.ssoUrl, certificate: idp.certificate })).toBe('sso.saml_missing');
    // Back to the provider the other tests use.
    expect((await admin.req('PUT', '/api/admin/orgs/demo/sso', config())).status).toBe(200);
  });

  it('publishes the installation as a service provider, for providers that read it', async () => {
    const meta = await new Browser().req('GET', '/api/auth/sso/saml/metadata');
    expect(meta.type).toContain('application/samlmetadata+xml');
    expect(meta.text).toContain(`entityID="${SP_ENTITY}"`);
    expect(meta.text).toContain(`Location="${ACS}"`);
    expect(meta.text).toContain('WantAssertionsSigned="true"');
  });
});

describe('signing in with a SAML provider', () => {
  it('asks the provider for this installation, and creates someone new with the teams their groups give', async () => {
    const r = await signIn({ nameId: 'marta@demo.com', attributes: { displayName: 'Marta Ruiz', groups: ['sales-spain', 'colombia', 'unrelated'] } });
    // The request names this installation and where to answer; it asks for no way of signing in.
    expect(r.request).toMatchObject({ issuer: SP_ENTITY, acs: ACS, destination: idp.ssoUrl });
    expect(r.request.xml).not.toContain('RequestedAuthnContext');
    expect(r.posted.location).toMatch(/^\/api\/auth\/sso\/saml\/finish\?state=/);
    expect(r.back).toMatchObject({ status: 303, location: '/' });
    const me = await r.browser.req('GET', '/api/me');
    expect(me.json.user).toMatchObject({ email: 'marta@demo.com', name: 'Marta Ruiz' });
    expect(me.json.teams.map((t: { id: string; role: string }) => `${t.id}:${t.role}`).sort()).toEqual(['demo/colombia:viewer', 'demo/spain:editor']);
    const log = await admin.req('GET', '/api/admin/orgs/demo/audit');
    expect(log.json.entries.find((e: { action: string }) => e.action === 'sso.provision')).toMatchObject({ target: 'marta@demo.com', details: { created: true } });
  });

  it('takes answers signed as each provider signs them: the assertion, the response, or both', async () => {
    for (const sign of ['response', 'both'] as const) {
      const r = await signIn({ nameId: 'marta@demo.com', sign, attributes: { groups: ['sales-spain'] } });
      expect(r.back.location, sign).toBe('/');
    }
  });

  it('reads Microsoft’s claims: the email from the user name, the name and the groups by their addresses', async () => {
    await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ groups_claim: 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups' }));
    const r = await signIn({
      nameId: 'AAAAAAAAAAAAAAAAAAAAAD-opaque-id',
      nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
      attributes: {
        'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name': 'pablo@demo.com',
        'http://schemas.microsoft.com/identity/claims/displayname': 'Pablo Gómez',
        'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups': 'colombia',
      },
    });
    expect(r.back.location).toBe('/');
    const me = await r.browser.req('GET', '/api/me');
    expect(me.json.user).toMatchObject({ email: 'pablo@demo.com', name: 'Pablo Gómez' });
    expect(me.json.teams.map((t: { id: string }) => t.id)).toEqual(['demo/colombia']);
    // He is that provider's account, not anyone with his email.
    const other = await signIn({ nameId: 'another-opaque-id', nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent', attributes: { email: 'pablo@demo.com' } });
    expect(other.back.location).toBe('/login?sso=sso.linked_elsewhere');
    await admin.req('PUT', '/api/admin/orgs/demo/sso', config());
  });

  it('refuses answers it cannot trust, and says why on the sign-in page', async () => {
    const where = async (answer: Partial<Answer>, o: Parameters<typeof signIn>[1] = {}) => (await signIn({ nameId: 'marta@demo.com', attributes: { groups: ['sales-spain'] }, ...answer }, o)).back.location;
    // Signed with another key, or not at all.
    expect(await where({ otherKey: true })).toBe('/login?sso=sso.bad_token');
    expect(await where({ sign: 'none' })).toBe('/login?sso=sso.bad_token');
    // For another service provider, from another provider, past its time, or answering another request.
    expect(await where({ audience: 'https://other.example/sp' })).toBe('/login?sso=sso.bad_token');
    expect(await where({ issuer: 'https://idp.other.example' })).toBe('/login?sso=sso.bad_token');
    expect(await where({ minutes: -10 })).toBe('/login?sso=sso.bad_token');
    expect(await where({}, { answerTo: '_not-the-request' })).toBe('/login?sso=sso.bad_token');
    // Finished in another browser than the one that started it.
    expect(await where({}, { otherBrowser: true })).toBe('/login?sso=sso.expired');
    // The provider did not sign the person in.
    expect(await where({ status: 'urn:oasis:names:tc:SAML:2.0:status:AuthnFailed' })).toBe('/login?sso=sso.denied');
    // A domain the organization did not name, and someone new whom no rule gives a team.
    expect(await where({ nameId: 'x@elsewhere.com' })).toBe('/login?sso=sso.domain');
    expect(await where({ nameId: 'new@demo.com', attributes: { groups: ['unrelated'] } })).toBe('/login?sso=sso.no_team');
    expect(await where({ nameId: 'opaque', nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent', attributes: {} })).toBe('/login?sso=sso.no_email');
  });

  it('takes an answer once: posted again, it only starts a new sign-in', async () => {
    const r = await signIn({ nameId: 'marta@demo.com', attributes: { groups: ['sales-spain'] } });
    expect(r.back.location).toBe('/');
    const again = await post({ SAMLResponse: r.response, RelayState: r.request.relayState });
    expect(again.location.startsWith(`${idp.ssoUrl}?SAMLRequest=`)).toBe(true);
    // And the old state cannot be finished again.
    expect((await r.browser.req('GET', `/api/auth/sso/saml/finish?state=${encodeURIComponent(r.request.relayState)}`)).location).toBe('/login?sso=sso.expired');
  });

  it('begins again from here a sign-in the provider’s portal started', async () => {
    const unsolicited = idp.answer({ audience: SP_ENTITY, acs: ACS, nameId: 'marta@demo.com' });
    const b = new Browser();
    const r = await b.req('POST', '/api/auth/sso/saml/acs', undefined, { form: { SAMLResponse: unsolicited }, origin: 'https://idp.example' });
    expect(r.status).toBe(303);
    const request = SamlIdp.request(r.location);
    expect(request.destination).toBe(idp.ssoUrl);
    // The browser now carries this sign-in's cookie, and the provider answers the new request.
    expect(b.cookies.has('pt_sso')).toBe(true);
    const posted = await post({ SAMLResponse: idp.answer({ inResponseTo: request.id, audience: SP_ENTITY, acs: ACS, nameId: 'marta@demo.com', attributes: { groups: ['sales-spain'] } }), RelayState: request.relayState });
    expect((await b.req('GET', posted.location)).location).toBe('/');
    // From a provider no organization here has, nothing starts.
    const stranger = new SamlIdp('https://idp.stranger.example');
    expect((await post({ SAMLResponse: stranger.answer({ audience: SP_ENTITY, acs: ACS, nameId: 'x@demo.com' }) })).location).toBe('/login?sso=sso.expired');
    // Other posts from other sites are still refused.
    expect((await new Browser().req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD }, { origin: 'https://idp.example' })).status).toBe(403);
  });

  it('reads no further than a provider nests an answer, so a post of nested tags does not hold the server', async () => {
    // Opening tags only, as many as the largest answer holds: read whole, it held the process for seconds.
    const nested = Buffer.from('<a>'.repeat(120_000)).toString('base64');
    const started = performance.now();
    expect((await post({ SAMLResponse: nested })).location).toBe('/login?sso=sso.expired');
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(claimedIssuer(Buffer.from(`${'<x>'.repeat(301)}<saml:Issuer>${idp.entityId}</saml:Issuer>`).toString('base64'))).toBe('');
    // An answer as providers write it still names its provider.
    expect(claimedIssuer(idp.answer({ audience: SP_ENTITY, acs: ACS, nameId: 'marta@demo.com' }))).toBe(idp.entityId);
  });

  it('switches back to OpenID Connect without keeping SAML’s settings, and asks for its secret', async () => {
    const r = await admin.req('PUT', '/api/admin/orgs/demo/sso', { ...config(), protocol: 'oidc', issuer: 'http://127.0.0.1:1', client_id: 'x' });
    expect(r.json).toMatchObject({ code: 'sso.missing', params: { p1: 'client secret' } });
  });
});

describe('what a SAML answer says', () => {
  const profile = (p: Partial<Profile> & Record<string, unknown>): Profile => ({ issuer: 'i', nameID: 'n', nameIDFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified', ...p });

  it('finds the email, the name and the groups where providers put them', () => {
    expect(samlPersonOf(profile({ nameID: 'A@Demo.com', givenName: 'Ana', sn: 'Ruiz', groups: ['a', 'b'] }), 'groups')).toEqual({
      subject: 'A@Demo.com',
      email: 'a@demo.com',
      name: 'Ana Ruiz',
      groups: ['a', 'b'],
    });
    expect(samlPersonOf(profile({ nameID: 'uid-1', 'urn:oid:0.9.2342.19200300.100.1.3': 'b@demo.com', memberOf: 'x' }), 'memberOf')).toMatchObject({ subject: 'uid-1', email: 'b@demo.com', name: 'b', groups: ['x'] });
    // A NameID made anew each time (transient) is not who they are: their email is.
    expect(samlPersonOf(profile({ nameID: '_t1', nameIDFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient', email: 'c@demo.com' }), 'groups').subject).toBe('email:c@demo.com');
  });

  it('reads certificates pasted as PEM or as the bare text metadata has, and metadata with several', () => {
    const second = selfSigned(generateKeyPairSync('rsa', { modulusLength: 2048 }), 'Next key');
    expect(readCertificates(idp.certificate + second)).toHaveLength(2);
    expect(readCertificates(idp.certificate.replace(/-----[^-]+-----|\s+/g, ''))).toEqual([idp.certificate.trim()]);
    expect(readIdpMetadata(idp.metadata({ certificates: [idp.certificate, second] })).certificates).toHaveLength(2);
    const expired = selfSigned(generateKeyPairSync('rsa', { modulusLength: 2048 }), 'Old key', 1, new Date('2020-01-01'));
    expect(() => readCertificates(expired)).not.toThrow();
  });

  it('reads a federation’s metadata by the entity that signs people in', () => {
    const own = idp.metadata().replace(/^<\?xml[^>]*>\s*/, '');
    const federation = `<md:EntitiesDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata">
  <md:EntityDescriptor entityID="https://sp.elsewhere.example/"><md:SPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"/></md:EntityDescriptor>
  ${own}
</md:EntitiesDescriptor>`;
    expect(readIdpMetadata(federation)).toMatchObject({ entityId: idp.entityId, ssoUrl: idp.ssoUrl });
  });

  it('refuses metadata that nests its elements deeper than any provider does', () => {
    const deep = `${'<x>'.repeat(5_000)}${idp.metadata({ certificates: [idp.certificate] })}`;
    expect(() => readIdpMetadata(deep)).toThrow(expect.objectContaining({ code: 'sso.saml_metadata' }));
  });
});
