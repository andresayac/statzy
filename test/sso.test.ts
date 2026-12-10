import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { acceptInvitation, addOrganizationAdmin, createInvitation } from '../src/access.js';
import { createOrganization, createTeam, createUser, setMember } from '../src/admin.js';
import { createApp } from '../src/app.js';
import { forgetProviders, personOf, teamsFor } from '../src/sso.js';
import { addDomain, useTxtLookup, verifyDomain } from '../src/domains.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';

/** Single sign-on with OpenID Connect, against a provider run here that signs its own ID tokens. */

const ORIGIN = 'http://localhost';
const CALLBACK = 'http://127.0.0.1:4000/api/auth/sso/callback';
const SECRET = 'client-secret-0123456789';

/** A small OpenID provider: discovery, keys, and a token endpoint for the codes a test hands out. */
async function startProvider() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { claims: JWTPayload; challenge: string; badKey?: boolean }>();
  const tokenRequests: URLSearchParams[] = [];
  let base = '';
  let issuerName = '';
  const server: Server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/.well-known/openid-configuration') {
      return send(200, { issuer: issuerName || base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks` });
    }
    if (req.url === '/jwks') return send(200, { keys: [jwk] });
    if (req.url === '/token' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        void (async () => {
          const form = new URLSearchParams(raw);
          tokenRequests.push(form);
          const grant = codes.get(form.get('code') ?? '');
          codes.delete(form.get('code') ?? '');
          if (!grant || form.get('client_secret') !== SECRET || form.get('redirect_uri') !== CALLBACK) return send(400, { error: 'invalid_grant' });
          // PKCE: the verifier sent now hashes to the challenge sent at the start.
          if (createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== grant.challenge) return send(400, { error: 'invalid_grant' });
          const token = await new SignJWT(grant.claims)
            .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
            .setIssuer(issuerName || base)
            .setAudience('platform-app')
            .setIssuedAt()
            .setExpirationTime('5m')
            .sign(grant.badKey ? other.privateKey : privateKey);
          send(200, { access_token: 'at', token_type: 'Bearer', id_token: token });
        })();
      });
      return;
    }
    send(404, { error: 'not_found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    get base() {
      return base;
    },
    tokenRequests,
    /** The provider names itself differently from its address (a misconfigured issuer). */
    nameItself(name: string) {
      issuerName = name;
    },
    /** What the provider says when the person signs in with this code. */
    grant(code: string, claims: JWTPayload, challenge: string, badKey = false) {
      codes.set(code, { claims, challenge, badKey });
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let world: World;
let app: Hono;
let provider: Awaited<ReturnType<typeof startProvider>>;

/** A browser: its cookies kept between requests. */
class Browser {
  cookies = new Map<string, string>();
  async req(method: string, path: string, body?: unknown) {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        host: 'localhost',
        ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...(method !== 'GET' ? { origin: ORIGIN } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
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
    return { status: res.status, json, location: res.headers.get('location') ?? '' };
  }
}

async function signInWithPassword(email: string) {
  const b = new Browser();
  const r = await b.req('POST', '/api/auth/login', { email, password: PASSWORD });
  return { browser: b, status: r.status, json: r.json };
}

/** Starts a sign-in, has the provider sign this person in, and comes back. */
async function sso(claims: JWTPayload, o: { email?: string; browser?: Browser; nonce?: string; badKey?: boolean; otherBrowser?: boolean } = {}) {
  const b = o.browser ?? new Browser();
  const start = await b.req('POST', '/api/auth/sso/start', o.email ? { email: o.email } : {});
  if (start.status !== 200) return { browser: b, start, back: null };
  const url = new URL(start.json.url);
  const code = `code-${Math.random()}`;
  provider.grant(code, { nonce: o.nonce ?? url.searchParams.get('nonce')!, ...claims }, url.searchParams.get('code_challenge')!, o.badKey);
  const finisher = o.otherBrowser ? new Browser() : b;
  const back = await finisher.req('GET', `/api/auth/sso/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(url.searchParams.get('state')!)}`);
  return { browser: finisher, start, back, url };
}

const config = (over: Record<string, unknown> = {}) => ({
  issuer: provider.base,
  client_id: 'platform-app',
  client_secret: SECRET,
  label: 'Company login',
  domains: 'demo.com',
  groups_claim: 'groups',
  rules: [
    { group: 'sales-spain', team: 'spain', role: 'editor' },
    { group: 'sales-leads', team: 'spain', role: 'lead' },
    { group: 'colombia', team: 'colombia', role: 'viewer' },
  ],
  required: false,
  enabled: true,
  ...over,
});

let admin: Browser;

beforeAll(async () => {
  world = await buildWorld();
  provider = await startProvider();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
  admin = (await signInWithPassword('ana@demo.com')).browser;
});

afterAll(async () => {
  useTxtLookup();
  await provider?.close();
  await world?.db.close();
});

beforeEach(() => forgetProviders());

describe('setting up single sign-on', () => {
  it('names only email domains the organization showed are its own', async () => {
    expect((await admin.req('PUT', '/api/admin/orgs/demo/sso', config())).json).toMatchObject({ code: 'sso.domain_unverified', params: { p1: 'demo.com' } });
    const added = await admin.req('POST', '/api/admin/orgs/demo/domains', { domain: ' Demo.com ' });
    expect(added.json).toMatchObject({ domain: 'demo.com', verified: false, record: { type: 'TXT', name: 'demo.com', value: expect.stringMatching(/^statzy-domain-verification=[0-9a-f]{32}$/) } });
    const txt: Record<string, string[]> = {};
    useTxtLookup(async (name) => txt[name] ?? []);
    expect((await admin.req('POST', '/api/admin/orgs/demo/domains/demo.com/verify', {})).json).toMatchObject({ code: 'domain.record_missing' });
    // Only an installation admin accepts one without its record.
    expect((await admin.req('POST', '/api/admin/orgs/demo/domains/demo.com/verify', { by_hand: true })).json.code).toBe('domain.by_hand');
    txt['demo.com'] = ['v=spf1 -all', added.json.record.value];
    const verified = await admin.req('POST', '/api/admin/orgs/demo/domains/demo.com/verify', {});
    expect(verified.json).toMatchObject({ domain: 'demo.com', verified: true, method: 'dns', record: null });
    expect((await admin.req('GET', '/api/admin/orgs/demo')).json.domains).toEqual([verified.json]);
    const log = await admin.req('GET', '/api/admin/orgs/demo/audit');
    expect(log.json.entries.slice(0, 2).map((e: { action: string; target: string }) => `${e.action} ${e.target}`)).toEqual(['domain.verify demo.com', 'domain.add demo.com']);
  });

  it('is for organization admins, and checks that the provider answers as the issuer it names', async () => {
    const luis = (await signInWithPassword('luis@demo.com')).browser;
    expect((await luis.req('PUT', '/api/admin/orgs/demo/sso', config())).status).toBe(404);
    expect((await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ issuer: 'http://intranet.example/realms/x' }))).json.code).toBe('sso.bad_url');
    expect((await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ issuer: 'http://127.0.0.1:1' }))).json.code).toBe('sso.unreachable');
    provider.nameItself('https://login.example.com/common/v2.0');
    expect((await admin.req('PUT', '/api/admin/orgs/demo/sso', config())).json).toMatchObject({ code: 'sso.issuer_mismatch' });
    provider.nameItself('');
    expect((await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ client_secret: '' }))).json).toMatchObject({ code: 'sso.missing', params: { p1: 'client secret' } });
    expect((await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ rules: [{ group: 'x', team: 'nope', role: 'viewer' }] }))).json.code).toBe('sso.bad_team');
    expect((await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ domains: '' }))).json.code).toBe('sso.no_domains');

    const saved = await admin.req('PUT', '/api/admin/orgs/demo/sso', config());
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({
      issuer: provider.base,
      has_secret: true,
      domains: ['demo.com'],
      rules: [{ group: 'sales-spain', team: 'spain', role: 'editor' }, { group: 'sales-leads', team: 'spain', role: 'lead' }, { group: 'colombia', team: 'colombia', role: 'viewer' }],
      redirect_uri: CALLBACK,
    });
    expect(JSON.stringify(saved.json)).not.toContain(SECRET);
    // Saved again without the secret: it keeps the one it has.
    expect((await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ client_secret: '', label: 'Demo SSO' }))).json).toMatchObject({ label: 'Demo SSO', has_secret: true });
    const stored = await world.db.query<{ client_secret: string }>('SELECT client_secret FROM organization_sso');
    expect(stored[0]!.client_secret).toMatch(/^v1:/);
    const org = await admin.req('GET', '/api/admin/orgs/demo');
    expect(org.json.sso).toMatchObject({ label: 'Demo SSO', enabled: true });
    const log = await admin.req('GET', '/api/admin/orgs/demo/audit');
    const entries = log.json.entries.filter((e: { action: string }) => e.action === 'org.sso');
    // The log keeps that a secret was sent, never the secret.
    expect(entries.map((e: { details: { client_secret: string } }) => e.details.client_secret)).toEqual(['', '(hidden)']);
    expect(JSON.stringify(log.json)).not.toContain(SECRET);
  });

  it('gives a domain to one organization only', async () => {
    await createOrganization(world.db, { name: 'Other', slug: 'other' });
    await createTeam(world.db, { organization: 'other', name: 'Ops' });
    await addOrganizationAdmin(world.db, { organization: 'other', email: 'ana@demo.com' });
    const taken = await admin.req('PUT', '/api/admin/orgs/other/sso', config({ domains: 'demo.com', rules: [] }));
    expect(taken.json).toMatchObject({ code: 'sso.domain_unverified', params: { p1: 'demo.com' } });
    // Nor can it verify a domain another organization has, whatever its record says.
    const theirs = await admin.req('POST', '/api/admin/orgs/other/domains', { domain: 'demo.com' });
    useTxtLookup(async () => [theirs.json.record.value]);
    expect((await admin.req('POST', '/api/admin/orgs/other/domains/demo.com/verify', {})).json).toMatchObject({ code: 'domain.taken', params: { p1: 'demo.com' } });
    expect((await admin.req('DELETE', '/api/admin/orgs/other/domains/demo.com')).json).toEqual({ ok: true });
    // A domain single sign-on uses stays until it is taken out of it.
    expect((await admin.req('DELETE', '/api/admin/orgs/demo/domains/demo.com')).json.code).toBe('domain.in_use');
    // An installation admin accepts one by hand: a domain with no public DNS.
    await world.db.query("UPDATE users SET is_admin = true WHERE email = 'ana@demo.com'");
    await admin.req('POST', '/api/admin/orgs/other/domains', { domain: 'intranet.example' });
    expect((await admin.req('GET', '/api/admin/orgs/other')).json.can_verify_by_hand).toBe(true);
    expect((await admin.req('POST', '/api/admin/orgs/other/domains/intranet.example/verify', { by_hand: true })).json).toMatchObject({ verified: true, method: 'admin' });
    await world.db.query("UPDATE users SET is_admin = false WHERE email = 'ana@demo.com'");
    useTxtLookup();
  });

  it("leaves the accounts of a verified domain to its organization's own invitations", async () => {
    const ana = (await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'ana@demo.com'"))[0]!.id;
    const team = async (org: string) =>
      (await world.db.query<{ id: string }>('SELECT t.id FROM teams t JOIN organizations o ON o.id = t.organization_id WHERE o.slug = $1 LIMIT 1', [org]))[0]!.id;
    const ops = { kind: 'team' as const, teamId: await team('other'), role: 'viewer' as const };
    // Another organization cannot make the account of someone of demo.com, whose link it would hold without email.
    await expect(createInvitation(world.db, { email: 'newbie@demo.com', invitedBy: ana, target: ops })).rejects.toMatchObject({
      code: 'invite.domain_elsewhere',
      params: { p1: 'demo.com', p2: 'newbie@demo.com' },
    });
    const refused = await admin.req('POST', '/api/admin/orgs/other/invitations', { email: 'newbie@demo.com' });
    expect(refused.json).toMatchObject({ code: 'invite.domain_elsewhere' });
    // Someone of demo.com who has an account is invited as before, and accepts signed in.
    const guest = (await createUser(world.db, { email: 'guest@demo.com', name: 'Guest' })).id;
    const toGuest = await createInvitation(world.db, { email: 'guest@demo.com', invitedBy: ana, target: ops });
    await acceptInvitation(world.db, toGuest.token, { userId: guest, email: 'guest@demo.com' });
    // The organization that verified the domain makes its accounts by invitation.
    const own = await createInvitation(world.db, { email: 'newbie@demo.com', invitedBy: ana, target: { ...ops, teamId: await team('demo') } });
    expect((await acceptInvitation(world.db, own.token, { name: 'Newbie', password: PASSWORD })).userId).toBeTruthy();

    // A domain verified after the invitation was sent: the account is no longer made from it.
    const early = await createInvitation(world.db, { email: 'late@later.example', invitedBy: ana, target: ops });
    const demo = (await world.db.query<{ id: string }>("SELECT id FROM organizations WHERE slug = 'demo'"))[0]!.id;
    await addDomain(world.db, demo, ana, 'later.example');
    await verifyDomain(world.db, demo, ana, 'later.example', true);
    await expect(acceptInvitation(world.db, early.token, { name: 'Late', password: PASSWORD })).rejects.toMatchObject({
      code: 'invite.account_elsewhere',
      params: { p1: 'later.example' },
    });
    expect(await world.db.query("SELECT 1 FROM users WHERE email = 'late@later.example'")).toHaveLength(0);
    expect(await world.db.query('SELECT 1 FROM invitations WHERE id = $1 AND accepted_at IS NULL', [early.id])).toHaveLength(1);
  });
});

describe('signing in with the provider', () => {
  it('offers the provider on the sign-in page', async () => {
    expect((await new Browser().req('GET', '/api/auth/options')).json.sso).toEqual({ label: 'Demo SSO' });
  });

  it('creates someone new with the teams their groups give, and opens a session', async () => {
    const r = await sso({ sub: 'u-marta', email: 'marta@demo.com', name: 'Marta Ruiz', groups: ['sales-spain', 'colombia', 'unrelated'] });
    expect(r.back).toMatchObject({ status: 303, location: '/' });
    // The provider was asked as PKCE and the client secret require.
    const asked = r.url!.searchParams;
    expect([asked.get('response_type'), asked.get('scope'), asked.get('code_challenge_method'), asked.get('redirect_uri')]).toEqual(['code', 'openid email profile', 'S256', CALLBACK]);
    const me = await r.browser.req('GET', '/api/me');
    expect(me.json.user).toMatchObject({ email: 'marta@demo.com', name: 'Marta Ruiz' });
    expect(me.json.teams.map((t: { id: string; role: string }) => `${t.id}:${t.role}`).sort()).toEqual(['demo/colombia:viewer', 'demo/spain:editor']);
    const team = await admin.req('GET', '/api/admin/teams/demo/spain');
    expect(team.json.members.find((m: { email: string }) => m.email === 'marta@demo.com')).toMatchObject({ role: 'editor', active: true, sso: true });
    const log = await admin.req('GET', '/api/admin/orgs/demo/audit');
    expect(log.json.entries.find((e: { action: string }) => e.action === 'sso.provision')).toMatchObject({ target: 'marta@demo.com', details: { created: true } });
  });

  it('follows the groups at each sign-in, and leaves alone what an admin set', async () => {
    // An admin makes her a lead of Spain by hand: that membership is the admin's from now on.
    await setMember(world.db, { team: 'demo/spain', email: 'marta@demo.com', role: 'lead' });
    // Her groups change at the provider: no longer in Colombia, still in Spain as an editor.
    const r = await sso({ sub: 'u-marta', email: 'marta@demo.com', groups: ['sales-spain'] });
    expect(r.back!.location).toBe('/');
    const me = await r.browser.req('GET', '/api/me');
    expect(me.json.teams.map((t: { id: string; role: string }) => `${t.id}:${t.role}`)).toEqual(['demo/spain:lead']);
  });

  it('signs in someone who already has an account, by their email, and links them', async () => {
    const r = await sso({ sub: 'u-luis', email: 'luis@demo.com', groups: [] });
    expect(r.back!.location).toBe('/');
    expect((await r.browser.req('GET', '/api/me')).json.user.email).toBe('luis@demo.com');
    // Another account of the provider with the same email is not him.
    const other = await sso({ sub: 'u-impostor', email: 'luis@demo.com', groups: [] });
    expect(other.back!.location).toBe('/login?sso=sso.linked_elsewhere');
  });

  it('leaves the teams of someone the directory keeps (SCIM) as it set them, whatever groups the token says', async () => {
    const omar = (await createUser(world.db, { email: 'omar@demo.com', name: 'Omar' })).id;
    await world.db.query(
      "INSERT INTO team_members (team_id, user_id, role, managed_by) SELECT t.id, $1, 'viewer', 'sso' FROM teams t JOIN organizations o ON o.id = t.organization_id WHERE o.slug = 'demo' AND t.slug = 'colombia'",
      [omar],
    );
    await world.db.query("INSERT INTO scim_users (organization_id, user_id, user_name, active) SELECT id, $1, 'omar@demo.com', true FROM organizations WHERE slug = 'demo'", [omar]);
    // The token carries no groups (the claim is not set up: the directory already sends them).
    const r = await sso({ sub: 'u-omar', email: 'omar@demo.com', groups: [] });
    expect(r.back!.location).toBe('/');
    expect((await r.browser.req('GET', '/api/me')).json.teams.map((x: { id: string; role: string }) => `${x.id}:${x.role}`)).toEqual(['demo/colombia:viewer']);
    await world.db.query('DELETE FROM scim_users WHERE user_id = $1', [omar]);
  });

  it('finds the provider by the email’s domain when an installation has several', async () => {
    await world.db.query(
      `INSERT INTO organization_sso (organization_id, issuer, client_id, client_secret, label, domains)
       SELECT id, 'https://idp.other.example', 'x', 'v1:x', 'Other SSO', ARRAY['other.example'] FROM organizations WHERE slug = 'other'`,
    );
    expect((await new Browser().req('GET', '/api/auth/options')).json.sso).toBe('discover');
    expect((await new Browser().req('POST', '/api/auth/sso/start', {})).json.code).toBe('sso.email_needed');
    expect((await new Browser().req('POST', '/api/auth/sso/start', { email: 'x@nowhere.example' })).json).toMatchObject({ code: 'sso.no_provider' });
    const r = await sso({ sub: 'u-marta', email: 'marta@demo.com', groups: ['sales-spain'] }, { email: 'marta@demo.com' });
    expect(r.url!.searchParams.get('login_hint')).toBe('marta@demo.com');
    expect(r.back!.location).toBe('/');
    await world.db.query("DELETE FROM organization_sso WHERE label = 'Other SSO'");
  });

  it('refuses what it cannot trust, and says why on the sign-in page', async () => {
    const refused = async (claims: JWTPayload, o: Parameters<typeof sso>[1] = {}) => (await sso(claims, o)).back!.location;
    // Finished in another browser than the one that started it.
    expect(await refused({ sub: 'u-marta', email: 'marta@demo.com' }, { otherBrowser: true })).toBe('/login?sso=sso.expired');
    // An answer for another sign-in (its nonce), or signed with another key.
    expect(await refused({ sub: 'u-marta', email: 'marta@demo.com' }, { nonce: 'not-this-one' })).toBe('/login?sso=sso.expired');
    expect(await refused({ sub: 'u-marta', email: 'marta@demo.com' }, { badKey: true })).toBe('/login?sso=sso.bad_token');
    // A domain the organization did not name, an email the provider did not verify, no email at all.
    expect(await refused({ sub: 'u-x', email: 'x@elsewhere.com', groups: ['sales-spain'] })).toBe('/login?sso=sso.domain');
    expect(await refused({ sub: 'u-y', email: 'y@demo.com', email_verified: false, groups: ['sales-spain'] })).toBe('/login?sso=sso.unverified');
    expect(await refused({ sub: 'u-z' })).toBe('/login?sso=sso.no_email');
    // Someone new whom no rule gives a team gets no account.
    expect(await refused({ sub: 'u-new', email: 'new@demo.com', groups: ['unrelated'] })).toBe('/login?sso=sso.no_team');
    expect((await world.db.query("SELECT 1 FROM users WHERE email = 'new@demo.com'")).length).toBe(0);
    // An installation admin, and someone who also belongs to another organization, keep their password.
    await world.db.query("UPDATE users SET is_admin = true WHERE email = 'eva@demo.com'");
    expect(await refused({ sub: 'u-eva', email: 'eva@demo.com', groups: ['colombia'] })).toBe('/login?sso=sso.installation_admin');
    await world.db.query("UPDATE users SET is_admin = false WHERE email = 'eva@demo.com'");
    await setMember(world.db, { team: 'other/ops', email: 'eva@demo.com', role: 'viewer' });
    expect(await refused({ sub: 'u-eva', email: 'eva@demo.com', groups: ['colombia'] })).toBe('/login?sso=sso.other_organization');
    // Someone the organization's directory deactivated does not get in with the provider either.
    await world.db.query(
      "INSERT INTO scim_users (organization_id, user_id, user_name, active) SELECT o.id, u.id, u.email, false FROM organizations o, users u WHERE o.slug = 'demo' AND u.email = 'marta@demo.com'",
    );
    expect(await refused({ sub: 'u-marta', email: 'marta@demo.com', groups: ['sales-spain'] })).toBe('/login?sso=sso.deactivated');
    await world.db.query('DELETE FROM scim_users');
    // The same state twice: the second time it is gone.
    const b = new Browser();
    const once = await sso({ sub: 'u-marta', email: 'marta@demo.com', groups: ['sales-spain'] }, { browser: b });
    expect(once.back!.location).toBe('/');
    const again = await b.req('GET', `/api/auth/sso/callback?code=c&state=${once.url!.searchParams.get('state')}`);
    expect(again.location).toBe('/login?sso=sso.expired');
    // The person said no at the provider.
    expect((await new Browser().req('GET', '/api/auth/sso/callback?error=access_denied&state=x')).location).toBe('/login?sso=sso.denied');
  });

  it('lets nobody in by an invitation past the provider when it is the only way in', async () => {
    await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ client_secret: '', required: true }));
    const ana = (await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'ana@demo.com'"))[0]!.id;
    const spain = (await world.db.query<{ id: string }>("SELECT t.id FROM teams t JOIN organizations o ON o.id = t.organization_id WHERE o.slug = 'demo' AND t.slug = 'spain'"))[0]!.id;
    const inv = await createInvitation(world.db, { email: 'nina@demo.com', invitedBy: ana, target: { kind: 'team', teamId: spain, role: 'viewer' } });
    const guest = new Browser();
    expect((await guest.req('GET', `/api/invitations/${inv.token}`)).json).toMatchObject({ sso_required: true, account_exists: false });
    // A forwarded link and a password of one's own: refused, and nothing is made.
    const withPassword = await guest.req('POST', `/api/invitations/${inv.token}/accept`, { name: 'Nina', password: PASSWORD });
    expect(withPassword).toMatchObject({ status: 403, json: { code: 'invite.sso_required' } });
    expect(await world.db.query("SELECT 1 FROM users WHERE email = 'nina@demo.com'")).toHaveLength(0);
    // Without one: the account is made with no password and no session; the provider signs her in next.
    const made = await guest.req('POST', `/api/invitations/${inv.token}/accept`, { name: 'Nina' });
    expect(made).toMatchObject({ status: 200, json: { ok: true, sso: true } });
    expect(guest.cookies.size).toBe(0);
    expect(await world.db.query("SELECT 1 FROM users WHERE email = 'nina@demo.com' AND password_hash IS NULL")).toHaveLength(1);
    // Her groups give her no team: the invitation's stays hers.
    const r = await sso({ sub: 'u-nina', email: 'nina@demo.com', groups: [] }, { browser: guest });
    expect(r.back!.location).toBe('/');
    expect((await guest.req('GET', '/api/me')).json.teams.map((t: { id: string; role: string }) => `${t.id}:${t.role}`)).toEqual(['demo/spain:viewer']);
    await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ client_secret: '', required: false }));
  });

  it('lets go of who people were at a provider when the organization moves to another, so nobody is locked out', async () => {
    const links = async () =>
      (await world.db.query<{ n: number }>("SELECT count(*)::int AS n FROM user_identities i JOIN organizations o ON o.id = i.organization_id WHERE o.slug = 'demo'"))[0]!.n;
    expect(await links()).toBeGreaterThan(0);
    // Saved again with the same provider: everyone stays linked.
    await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ client_secret: '' }));
    expect(await links()).toBeGreaterThan(0);
    // Another provider (here: the one saved before named another issuer) knows them by other ids.
    await world.db.query("UPDATE organization_sso SET issuer = 'https://idp.before.example' WHERE organization_id = (SELECT id FROM organizations WHERE slug = 'demo')");
    await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ client_secret: '' }));
    expect(await links()).toBe(0);
    // Luis signs in at the new one as another subject, and is linked again instead of refused.
    const r = await sso({ sub: 'u-luis-new', email: 'luis@demo.com', groups: [] });
    expect(r.back!.location).toBe('/');
    expect(await links()).toBe(1);
  });

  it('can be the only way in for the organization’s people, never for installation admins', async () => {
    await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ client_secret: '', required: true }));
    const luis = await signInWithPassword('luis@demo.com');
    expect(luis).toMatchObject({ status: 403, json: { code: 'auth.sso_required' } });
    // A wrong password still says only that.
    expect((await new Browser().req('POST', '/api/auth/login', { email: 'luis@demo.com', password: 'wrong-password' })).status).toBe(401);
    await world.db.query("UPDATE users SET is_admin = true WHERE email = 'luis@demo.com'");
    expect((await signInWithPassword('luis@demo.com')).status).toBe(200);
    await world.db.query("UPDATE users SET is_admin = false WHERE email = 'luis@demo.com'");
    // Off again, and then removed: passwords work, and the page offers no provider.
    await admin.req('PUT', '/api/admin/orgs/demo/sso', config({ client_secret: '', required: false, enabled: false }));
    expect((await signInWithPassword('luis@demo.com')).status).toBe(200);
    expect((await new Browser().req('GET', '/api/auth/options')).json.sso).toBeNull();
    expect((await admin.req('DELETE', '/api/admin/orgs/demo/sso')).status).toBe(200);
    // The links to its accounts go with it.
    expect(await world.db.query("SELECT 1 FROM user_identities i JOIN organizations o ON o.id = i.organization_id WHERE o.slug = 'demo'")).toHaveLength(0);
    expect((await admin.req('GET', '/api/admin/orgs/demo')).json.sso).toBeNull();
  });

  it('is never the only way in for people of another organization, whatever domains it names', async () => {
    await createOrganization(world.db, { name: 'Squatter', slug: 'squatter' });
    await world.db.query(
      `INSERT INTO organization_sso (organization_id, issuer, client_id, client_secret, label, domains, rules, required, enabled)
       SELECT id, 'https://idp.squatter.example', 'x', 'v1:x', 'Squatter', ARRAY['demo.com'], '[]'::jsonb, true, true FROM organizations WHERE slug = 'squatter'`,
    );
    // Luis works in demo only: an organization he is not in has no say in how he signs in.
    expect((await signInWithPassword('luis@demo.com')).status).toBe(200);
    await world.db.query("DELETE FROM organization_sso WHERE organization_id = (SELECT id FROM organizations WHERE slug = 'squatter')");
  });
});

describe('what an ID token says', () => {
  it('takes the email from the email, or from a username that is one (Microsoft)', () => {
    expect(personOf({ sub: 's', email: 'A@Demo.com', name: 'A' }, 'groups')).toEqual({ subject: 's', email: 'a@demo.com', name: 'A', groups: [] });
    expect(personOf({ sub: 's', preferred_username: 'b@demo.com', given_name: 'B', family_name: 'C', roles: ['x'] }, 'roles')).toEqual({
      subject: 's',
      email: 'b@demo.com',
      name: 'B C',
      groups: ['x'],
    });
    expect(personOf({ sub: 's', email: 'c@demo.com', groups: 'one' }, 'groups').groups).toEqual(['one']);
  });

  it('gives each team the highest role its rules give, and "*" to everyone', () => {
    const rules = [
      { group: '*', team: 't1', role: 'viewer' as const },
      { group: 'a', team: 't1', role: 'editor' as const },
      { group: 'b', team: 't2', role: 'lead' as const },
    ];
    expect([...teamsFor(rules, ['a'])]).toEqual([['t1', 'editor']]);
    expect([...teamsFor(rules, [])]).toEqual([['t1', 'viewer']]);
  });
});

