import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { log, errorText } from './log.js';
import { createRemoteJWKSet, customFetch, errors as joseErrors, jwtVerify, type JWTPayload } from 'jose';
import { isEmail, MAX_NAME_LENGTH, removeMember, ROLES, type Role } from './admin.js';
import { audit } from './audit.js';
import { hashToken, type SecretBox } from './crypto.js';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import { outboundFetch, textWithin } from './outbound.js';
import { certificateInfo, checkSamlResponse, claimedIssuer, fetchIdpMetadata, newRequestId, readCertificates, readIdpMetadata, samlSignInUrl, serviceProvider, type CertificateInfo, type SamlProvider, type ServiceProvider } from './saml.js';
import { parseDomains } from './schedules/outside.js';
import { verifiedDomains } from './domains.js';
import type { SsoProtocol, SsoRule } from './shared/api/access.js';
export type { SsoProtocol, SsoRule } from './shared/api/access.js';

/**
 * Single sign-on with OpenID Connect (Microsoft Entra ID, Google Workspace,
 * Keycloak, Okta…) or SAML 2.0 (saml.ts). An organization admin registers the organization's
 * identity provider for its email domains; people of those domains then sign
 * in there (with whatever it asks: its password, a second factor) and come
 * back with a session here. The provider's groups can give them teams.
 *
 * The flow is the authorization code with PKCE: the state is kept here for
 * ten minutes, tied to the browser that started it (a cookie), so nobody can
 * finish a sign-in for someone else's browser; the ID token is checked
 * against the provider's keys, issuer, audience, age and nonce.
 *
 * Trust stays inside the organization: its provider signs in only people
 * whose every team is in that organization, never installation admins, so an
 * organization admin's provider cannot reach anyone else's account.
 */

export const SSO_STATE_MINUTES = 10;
/** The cookie that ties a sign-in under way to its browser. */
export const SSO_BROWSER_COOKIE = 'pt_sso';
export const SSO_CALLBACK_PATH = '/api/auth/sso/callback';
const MAX_RULES = 50;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_DOCUMENT_BYTES = 1_000_000;
const DISCOVERY_CACHE_MS = 60 * 60_000;
/** Group names as providers send them: names, paths or ids, not code. */
const GROUP = /^[^\u0000-\u001f]{1,200}$/;
const CLAIM = /^[A-Za-z0-9_.:/-]{1,100}$/;
const ROLE_RANK: Record<Role, number> = { viewer: 1, editor: 2, lead: 3 };

interface SsoRow {
  organization_id: string;
  protocol: SsoProtocol;
  /** OpenID Connect: the issuer. SAML: the provider's entity id. */
  issuer: string;
  client_id: string;
  client_secret: string;
  label: string;
  domains: string[];
  groups_claim: string;
  rules: SsoRule[];
  required: boolean;
  enabled: boolean;
  saml_sso_url: string;
  saml_certificates: string[];
  saml_metadata_url: string;
  updated_at: Date | string;
}

/** The provider's settings as an organization admin sees them: the secret never goes back. */
export interface SsoView {
  protocol: SsoProtocol;
  /** OpenID Connect: the issuer. SAML: the provider's entity id. */
  issuer: string;
  client_id: string;
  has_secret: boolean;
  label: string;
  domains: string[];
  groups_claim: string;
  /** team is the team's id in the organization (its slug). */
  rules: SsoRule[];
  required: boolean;
  enabled: boolean;
  /** Where the provider sends people back: registered with it as the redirect URI. */
  redirect_uri: string;
  /** SAML: where people sign in at the provider, where its metadata was read from, and its certificates. */
  saml: { sso_url: string; metadata_url: string; certificates: CertificateInfo[] } | null;
  /** What the installation is as a SAML service provider, for the provider's settings. */
  service_provider: ServiceProvider;
  updated_at: string;
}

const sha = hashToken;
const random = () => randomBytes(32).toString('base64url');
const fail = (message: string, code: string, params?: Record<string, string | number>) => new UserError(message, 'invalid', code, params);

// ---------------------------------------------------------------- the provider

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** A provider's address: https, or http on this machine (a provider run for tests or development). */
export function providerUrl(value: unknown, what: string, code = 'sso.bad_url'): URL {
  let url: URL;
  try {
    url = new URL(String(value));
  } catch {
    throw fail(`The ${what} is not an address. Write it as https://…`, code, { p1: what });
  }
  const local = url.protocol === 'http:' && LOOPBACK.has(url.hostname);
  if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.hash) {
    throw fail(`The ${what} must be an https address without a user, a password or a #.`, code, { p1: what });
  }
  return url;
}

const trimSlash = (s: string) => s.replace(/\/+$/, '');

/** Reads a small JSON document from the provider, in time. */
async function readJson(url: URL | string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    // Not the machine's metadata service: the issuer, and the addresses its discovery names, are checked.
    res = await outboundFetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    throw fail(`The identity provider could not be reached (${err instanceof Error ? err.message : String(err)}).`, 'sso.unreachable');
  }
  // Read no further than the size: a document larger than a provider's own is not read whole.
  const text = await textWithin(res, MAX_DOCUMENT_BYTES);
  if (text === null) throw fail('The identity provider answered with a document too large to be one of its own.', 'sso.bad_answer');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const reason = json && typeof json === 'object' ? String((json as Record<string, unknown>)['error_description'] ?? (json as Record<string, unknown>)['error'] ?? '') : '';
    throw fail(`The identity provider answered ${res.status}${reason ? `: ${reason.slice(0, 300)}` : ''}.`, 'sso.provider_error', { p1: res.status, p2: reason.slice(0, 300) });
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw fail('The identity provider did not answer with JSON.', 'sso.bad_answer');
  return json as Record<string, unknown>;
}

const discoveries = new Map<string, { doc: Discovery; at: number }>();
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** The provider's endpoints, from its discovery document (kept an hour), which must name the same issuer. */
export async function discover(issuer: string): Promise<Discovery> {
  const cached = discoveries.get(issuer);
  if (cached && Date.now() - cached.at < DISCOVERY_CACHE_MS) return cached.doc;
  const base = providerUrl(issuer, 'issuer');
  const doc = await readJson(`${trimSlash(base.href)}/.well-known/openid-configuration`);
  const named = typeof doc['issuer'] === 'string' ? doc['issuer'] : '';
  if (trimSlash(named) !== trimSlash(issuer)) {
    throw fail(
      `The provider names itself ${named || '(nothing)'}, not ${issuer}. Use its own issuer address: for Microsoft, the one with your tenant's id, not "common".`,
      'sso.issuer_mismatch',
      { p1: named, p2: issuer },
    );
  }
  const endpoints = ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const;
  for (const e of endpoints) providerUrl(doc[e], e.replace(/_/g, ' '));
  const found: Discovery = {
    issuer: named,
    authorization_endpoint: String(doc['authorization_endpoint']),
    token_endpoint: String(doc['token_endpoint']),
    jwks_uri: String(doc['jwks_uri']),
  };
  discoveries.set(issuer, { doc: found, at: Date.now() });
  return found;
}

function keysOf(jwksUri: string) {
  let set = keySets.get(jwksUri);
  if (!set) {
    set = createRemoteJWKSet(new URL(jwksUri), { timeoutDuration: FETCH_TIMEOUT_MS, cooldownDuration: 30_000, cacheMaxAge: DISCOVERY_CACHE_MS, [customFetch]: outboundFetch });
    keySets.set(jwksUri, set);
  }
  return set;
}

/** Forgets what was read from providers: their endpoints and keys (tests, and a provider whose settings changed). */
export function forgetProviders(): void {
  discoveries.clear();
  keySets.clear();
}

// ---------------------------------------------------------------- settings

async function row(db: Db, organizationId: string): Promise<SsoRow | null> {
  return (await db.query<SsoRow>('SELECT * FROM organization_sso WHERE organization_id = $1', [organizationId]))[0] ?? null;
}

/** The organization's single sign-on as its admins see it, with each rule's team by its id; null when it has none. */
export async function ssoSettings(db: Db, organizationId: string, publicUrl: string): Promise<SsoView | null> {
  const r = await row(db, organizationId);
  if (!r) return null;
  const teams = new Map((await db.query<{ id: string; slug: string }>('SELECT id, slug FROM teams WHERE organization_id = $1', [organizationId])).map((t) => [t.id, t.slug]));
  return {
    protocol: r.protocol,
    issuer: r.issuer,
    client_id: r.client_id,
    has_secret: Boolean(r.client_secret),
    label: r.label,
    domains: r.domains,
    groups_claim: r.groups_claim,
    // A rule whose team was deleted gives nothing, and is not shown.
    rules: r.rules.flatMap((rule) => (teams.has(rule.team) ? [{ ...rule, team: teams.get(rule.team)! }] : [])),
    required: r.required,
    enabled: r.enabled,
    redirect_uri: `${publicUrl}${SSO_CALLBACK_PATH}`,
    saml:
      r.protocol === 'saml'
        ? { sso_url: r.saml_sso_url, metadata_url: r.saml_metadata_url, certificates: r.saml_certificates.map(certificateInfo) }
        : null,
    service_provider: serviceProvider(publicUrl),
    updated_at: new Date(r.updated_at).toISOString(),
  };
}

/** A SAML provider as saved. */
const samlOf = (r: SsoRow): SamlProvider => ({ entityId: r.issuer, ssoUrl: r.saml_sso_url, certificates: r.saml_certificates });

/**
 * A SAML provider from what an admin gave: the address of its metadata (read
 * now), its metadata pasted, or its entity id, sign-in address and certificate.
 */
async function samlProviderFrom(b: Record<string, unknown>, current: SsoRow | null): Promise<SamlProvider & { metadataUrl: string }> {
  const str = (key: string) => (typeof b[key] === 'string' ? (b[key] as string).trim() : '');
  const metadataUrl = str('metadata_url');
  if (metadataUrl) {
    const url = providerUrl(metadataUrl, 'metadata address', 'sso.saml_bad_url');
    return { ...(await fetchIdpMetadata(url)), metadataUrl: url.href };
  }
  const metadataXml = str('metadata_xml');
  if (metadataXml) return { ...readIdpMetadata(metadataXml), metadataUrl: '' };
  const entityId = str('entity_id');
  if (!entityId) throw fail('Write the provider’s entity id, its sign-in address and its certificate, or the address of its metadata.', 'sso.saml_missing');
  if (entityId.length > 500) throw fail('The entity id is too long (at most 500 characters).', 'sso.too_long', { p1: 'entity id', p2: 500 });
  const ssoUrl = str('sso_url');
  if (!ssoUrl) throw fail('Write the provider’s entity id, its sign-in address and its certificate, or the address of its metadata.', 'sso.saml_missing');
  // Left empty, the certificates saved before stay.
  const kept = current?.protocol === 'saml' ? current.saml_certificates : [];
  const certificates = !str('certificate') && kept.length ? kept : readCertificates(str('certificate'));
  return { entityId, ssoUrl, certificates, metadataUrl: '' };
}

/**
 * Saves the organization's single sign-on, after checking that the provider
 * answers as one: its discovery document names the same issuer, with https
 * endpoints. A secret left out keeps the one saved; a domain can belong to
 * one organization's single sign-on only.
 */
export async function saveSso(
  db: Db,
  box: SecretBox,
  o: { organizationId: string; userId: string; input: Record<string, unknown>; publicUrl: string },
): Promise<SsoView> {
  const b = o.input;
  const current = await row(db, o.organizationId);
  const protocol: SsoProtocol = b['protocol'] === 'saml' ? 'saml' : 'oidc';
  const text = (key: string, max: number, what: string): string => {
    const v = typeof b[key] === 'string' ? (b[key] as string).trim() : '';
    if (!v) throw fail(`Write the ${what}.`, 'sso.missing', { p1: what });
    if (v.length > max) throw fail(`The ${what} is too long (at most ${max} characters).`, 'sso.too_long', { p1: what, p2: max });
    return v;
  };
  const oidc = protocol === 'oidc';
  const issuer = oidc ? trimSlash(providerUrl(text('issuer', 500, 'issuer'), 'issuer').href) : '';
  const clientId = oidc ? text('client_id', 300, 'client id') : '';
  const secretInput = oidc && typeof b['client_secret'] === 'string' ? (b['client_secret'] as string).trim() : '';
  // A secret is kept from an OpenID Connect provider saved before, not from a SAML one, which has none.
  if (oidc && !secretInput && !current?.client_secret) throw fail('Write the client secret.', 'sso.missing', { p1: 'client secret' });
  if (secretInput.length > 2000) throw fail('The client secret is too long.', 'sso.too_long', { p1: 'client secret', p2: 2000 });
  const label = text('label', 40, 'name on the button');
  const domains = parseDomains(b['domains'] ?? []);
  if (!domains.length) throw fail('Name at least one email domain, such as example.com: its people sign in with this provider.', 'sso.no_domains');
  // Only domains the organization showed are its own: a provider signs in their people, and a directory creates them.
  const verified = await verifiedDomains(db, o.organizationId);
  const unverified = domains.filter((d) => !verified.includes(d));
  if (unverified.length) {
    throw fail(`Verify ${unverified.join(', ')} first, in the organization's email domains, above: single sign-on names only the organization's own domains.`, 'sso.domain_unverified', {
      p1: unverified.join(', '),
    });
  }
  const groupsClaim = typeof b['groups_claim'] === 'string' && b['groups_claim'].trim() ? b['groups_claim'].trim() : 'groups';
  if (!CLAIM.test(groupsClaim)) throw fail('The groups claim (or attribute) is a name, such as groups or roles.', 'sso.bad_claim');
  const teams = new Map(
    (await db.query<{ id: string; slug: string }>('SELECT id, slug FROM teams WHERE organization_id = $1', [o.organizationId])).map((t) => [t.slug, t.id]),
  );
  const rawRules = Array.isArray(b['rules']) ? (b['rules'] as unknown[]) : [];
  if (rawRules.length > MAX_RULES) throw fail(`At most ${MAX_RULES} rules.`, 'sso.too_many_rules', { p1: MAX_RULES });
  const rules: SsoRule[] = rawRules.map((x) => {
    const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const group = typeof r['group'] === 'string' ? r['group'].trim() : '';
    const team = typeof r['team'] === 'string' ? teams.get(r['team']) : undefined;
    const role = r['role'] as Role;
    if (!GROUP.test(group)) throw fail('Each rule names a group of the provider, or * for everyone who signs in.', 'sso.bad_rule');
    if (!team) throw fail(`Each rule names a team of the organization: "${String(r['team'] ?? '')}" is not one.`, 'sso.bad_team', { p1: String(r['team'] ?? '') });
    if (!ROLES.includes(role)) throw fail(`The role must be one of: ${ROLES.join(', ')}.`, 'role.invalid', { p1: ROLES.join(', ') });
    return { group, team, role };
  });
  const taken = await db.query<{ name: string; domain: string }>(
    `SELECT o.name, d AS domain FROM organization_sso s JOIN organizations o ON o.id = s.organization_id, unnest(s.domains) AS d
      WHERE s.organization_id <> $1 AND d = ANY($2)`,
    [o.organizationId, domains],
  );
  if (taken.length) {
    throw fail(`${taken[0]!.domain} already signs in with another organization's provider.`, 'sso.domain_taken', { p1: taken[0]!.domain });
  }
  // The provider answers as one: what is saved works from the first sign-in.
  let saml: (SamlProvider & { metadataUrl: string }) | null = null;
  if (oidc) {
    forgetProviders();
    await discover(issuer);
  } else {
    saml = await samlProviderFrom(b, current);
    providerUrl(saml.ssoUrl, 'sign-in address', 'sso.saml_bad_url');
    if (!saml.entityId) throw fail('The provider’s metadata has no entity id.', 'sso.saml_metadata');
  }
  const secret = !oidc ? '' : secretInput ? box.seal(secretInput) : current!.client_secret;
  const named = saml ? saml.entityId : issuer;
  // Another provider (or protocol) knows the same people by other ids: the links to the one before are let go,
  // so each person is linked again at their next sign-in instead of being refused as someone else.
  const moved = current !== null && (current.protocol !== protocol || current.issuer !== named);
  await db.transaction(async (tx) => {
    if (moved) await tx.query('DELETE FROM user_identities WHERE organization_id = $1', [o.organizationId]);
    await tx.query(
      `INSERT INTO organization_sso (organization_id, protocol, issuer, client_id, client_secret, label, domains, groups_claim, rules, required, enabled, updated_by,
         saml_sso_url, saml_certificates, saml_metadata_url, updated_at)
       VALUES ($1, $12, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $13, $14, $15, now())
       ON CONFLICT (organization_id) DO UPDATE SET protocol = $12, issuer = $2, client_id = $3, client_secret = $4, label = $5, domains = $6, groups_claim = $7,
         rules = $8::jsonb, required = $9, enabled = $10, updated_by = $11, saml_sso_url = $13, saml_certificates = $14, saml_metadata_url = $15, updated_at = now()`,
      [
        o.organizationId,
        named,
        clientId,
        secret,
        label,
        domains,
        groupsClaim,
        JSON.stringify(rules),
        b['required'] === true,
        b['enabled'] !== false,
        o.userId,
        protocol,
        saml?.ssoUrl ?? '',
        saml?.certificates ?? [],
        saml?.metadataUrl ?? '',
      ],
    );
  });
  return (await ssoSettings(db, o.organizationId, o.publicUrl))!;
}

/** Takes single sign-on away, and the links of people to their accounts at the provider with it. */
export async function removeSso(db: Db, organizationId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query('DELETE FROM user_identities WHERE organization_id = $1', [organizationId]);
    await tx.query('DELETE FROM organization_sso WHERE organization_id = $1', [organizationId]);
  });
}

/**
 * What the sign-in page offers: a button with the provider's name when the
 * installation has one single sign-on, "discover" (an email first, to find
 * its organization's provider) when it has several, null when none.
 */
export async function ssoOption(db: Db): Promise<{ label: string } | 'discover' | null> {
  const rows = await db.query<{ label: string }>('SELECT label FROM organization_sso WHERE enabled ORDER BY organization_id LIMIT 2');
  if (!rows.length) return null;
  return rows.length === 1 ? { label: rows[0]!.label } : 'discover';
}

/** SQL: the person $1 belongs to an organization other than the one aliased `o`, by a team or as its admin. */
const ELSEWHERE = (org: string) => `(
  EXISTS (SELECT 1 FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1 AND t.organization_id <> ${org})
  OR EXISTS (SELECT 1 FROM organization_admins a WHERE a.user_id = $1 AND a.organization_id <> ${org})
)`;

/**
 * Whether someone who knows their password may still use it. Not when an
 * organization they belong to signs in its people of their email's domain
 * only with its provider, or its directory deactivated them; but only when
 * that organization is all they have here. Someone who also belongs to
 * another one keeps their password (that provider does not sign them in, see
 * provision), and an organization never decides how the people of other
 * organizations sign in, whatever domain it names. Installation admins always
 * may, so no provider can lock them out.
 */
export async function passwordAllowed(db: Db, userId: string, email: string): Promise<boolean> {
  const admin = await db.query<{ is_admin: boolean }>('SELECT is_admin FROM users WHERE id = $1', [userId]);
  if (admin[0]?.is_admin) return true;
  const deactivated = await db.query(`SELECT 1 FROM scim_users s WHERE s.user_id = $1 AND NOT s.active AND NOT ${ELSEWHERE('s.organization_id')} LIMIT 1`, [userId]);
  if (deactivated.length) return false;
  const domain = email.split('@')[1] ?? '';
  const rows = await db.query(
    `SELECT 1 FROM organization_sso s WHERE s.enabled AND s.required AND $2 = ANY(s.domains)
        AND (EXISTS (SELECT 1 FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1 AND t.organization_id = s.organization_id)
             OR EXISTS (SELECT 1 FROM organization_admins a WHERE a.user_id = $1 AND a.organization_id = s.organization_id))
        AND NOT ${ELSEWHERE('s.organization_id')}
      LIMIT 1`,
    [userId, domain],
  );
  return rows.length === 0;
}

// ---------------------------------------------------------------- signing in

/**
 * Starts a sign-in: the address of the provider's page, and the value of the
 * cookie that ties the sign-in to this browser. With an email, its domain's
 * provider; without, the installation's only one.
 */
export async function startSso(db: Db, o: { email?: string | undefined; organizationId?: string; publicUrl: string }): Promise<{ url: string; browser: string }> {
  const email = (o.email ?? '').trim().toLowerCase();
  const domain = email.includes('@') ? email.split('@').pop()! : '';
  const configs = o.organizationId
    ? await db.query<SsoRow>('SELECT * FROM organization_sso WHERE enabled AND organization_id = $1', [o.organizationId])
    : email
      ? await db.query<SsoRow>('SELECT * FROM organization_sso WHERE enabled AND $1 = ANY(domains)', [domain])
      : await db.query<SsoRow>('SELECT * FROM organization_sso WHERE enabled LIMIT 2');
  if (configs.length !== 1) {
    throw new UserError(
      email ? `No organization here signs in ${domain || 'this email'} with single sign-on. Sign in with your password.` : 'Write your email to find your organization’s single sign-on.',
      'not_found',
      email ? 'sso.no_provider' : 'sso.email_needed',
      { p1: domain },
    );
  }
  const config = configs[0]!;
  if (config.protocol === 'saml') {
    // The state comes back as the RelayState; the request's id is what the answer must name.
    const relayState = random();
    const browser = random();
    const requestId = newRequestId();
    await db.query("INSERT INTO sso_states (state_hash, browser_hash, organization_id, verifier, nonce) VALUES ($1, $2, $3, '', $4)", [
      sha(relayState),
      sha(browser),
      config.organization_id,
      requestId,
    ]);
    return { url: await samlSignInUrl(samlOf(config), { publicUrl: o.publicUrl, requestId, relayState }), browser };
  }
  const doc = await discover(config.issuer);
  const state = random();
  const browser = random();
  const verifier = random();
  const nonce = random();
  await db.query('INSERT INTO sso_states (state_hash, browser_hash, organization_id, verifier, nonce) VALUES ($1, $2, $3, $4, $5)', [
    sha(state),
    sha(browser),
    config.organization_id,
    verifier,
    nonce,
  ]);
  const url = new URL(doc.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.client_id);
  url.searchParams.set('redirect_uri', `${o.publicUrl}${SSO_CALLBACK_PATH}`);
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
  url.searchParams.set('code_challenge_method', 'S256');
  if (email) url.searchParams.set('login_hint', email);
  return { url: url.href, browser };
}

/** What the ID token says of the person. */
export interface SsoPerson {
  subject: string;
  email: string;
  name: string;
  groups: string[];
}

/** The person an ID token names: its email (or a username that is one), its name and its groups. */
export function personOf(claims: JWTPayload, groupsClaim: string): SsoPerson {
  const str = (k: string) => (typeof claims[k] === 'string' ? (claims[k] as string).trim() : '');
  if (!claims.sub) throw fail('The identity provider did not say who signed in.', 'sso.bad_token');
  // Microsoft names people by their user name (an email) when "email" is not set up for the app.
  const email = [str('email'), str('preferred_username'), str('upn')].map((e) => e.toLowerCase()).find(isEmail) ?? '';
  if (!email) throw fail('The identity provider did not give your email. Ask your administrator to add the email claim to the app.', 'sso.no_email');
  if (claims['email_verified'] === false) throw fail('Your identity provider has not verified your email, so it cannot sign you in here.', 'sso.unverified');
  const name = (str('name') || [str('given_name'), str('family_name')].filter(Boolean).join(' ') || email.split('@')[0]!).slice(0, MAX_NAME_LENGTH);
  const raw = claims[groupsClaim];
  const groups = (Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []).filter((g): g is string => typeof g === 'string');
  return { subject: claims.sub, email, name, groups };
}

/**
 * Finishes a sign-in the provider sent back: the state must be one this
 * server started less than ten minutes ago, in this browser; the code is
 * exchanged for an ID token, which is checked, and the person found or
 * created with the teams the rules give them.
 */
export async function finishSso(
  db: Db,
  box: SecretBox,
  o: { state: string; code: string; browser: string; publicUrl: string },
): Promise<{ userId: string }> {
  const expired = () => fail('This sign-in expired or was started in another browser. Start it again.', 'sso.expired');
  if (!o.state || !o.code || !o.browser) throw expired();
  const started = (
    await db.query<{ browser_hash: string; organization_id: string; verifier: string; nonce: string; created_at: Date | string }>(
      'DELETE FROM sso_states WHERE state_hash = $1 RETURNING browser_hash, organization_id, verifier, nonce, created_at',
      [sha(o.state)],
    )
  )[0];
  if (!started || Date.now() - new Date(started.created_at).getTime() > SSO_STATE_MINUTES * 60_000) throw expired();
  const a = Buffer.from(sha(o.browser));
  const b = Buffer.from(started.browser_hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw expired();
  const config = await row(db, started.organization_id);
  if (!config?.enabled) throw fail('This organization no longer signs in with single sign-on.', 'sso.off');
  // A sign-in started with a SAML provider is not finished here.
  if (config.protocol !== 'oidc') throw expired();
  const doc = await discover(config.issuer);
  const tokens = await readJson(doc.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: o.code,
      redirect_uri: `${o.publicUrl}${SSO_CALLBACK_PATH}`,
      client_id: config.client_id,
      client_secret: box.open(config.client_secret),
      code_verifier: started.verifier,
    }),
  });
  if (typeof tokens['id_token'] !== 'string') throw fail('The identity provider gave no ID token. Check that the app has the openid scope.', 'sso.bad_token');
  let claims: JWTPayload;
  try {
    ({ payload: claims } = await jwtVerify(tokens['id_token'], keysOf(doc.jwks_uri), { issuer: doc.issuer, audience: config.client_id, clockTolerance: 60, maxTokenAge: '10m' }));
  } catch (err) {
    const why = err instanceof joseErrors.JOSEError ? err.code : 'unreadable';
    log.warn('sso', 'An ID token was refused', { why, error: errorText(err) });
    throw fail('The identity provider’s answer could not be checked, so you were not signed in. Try again; if it fails again, tell your administrator.', 'sso.bad_token');
  }
  if (claims['nonce'] !== started.nonce) throw expired();
  const person = personOf(claims, config.groups_claim);
  return { userId: await provision(db, config, person) };
}

/**
 * A SAML provider's answer, posted from its site: when it answers a sign-in
 * started here less than ten minutes ago, it is kept for that sign-in, and the
 * browser goes on to finish it (with the cookie a post from another site does
 * not carry). Returns whether it was kept.
 */
export async function keepSamlResponse(db: Db, o: { relayState: string; response: string }): Promise<boolean> {
  if (!o.relayState) return false;
  const kept = await db.query(
    `UPDATE sso_states SET response = $2 WHERE state_hash = $1 AND response IS NULL AND verifier = '' AND created_at > now() - make_interval(mins => $3) RETURNING 1`,
    [sha(o.relayState), o.response, SSO_STATE_MINUTES],
  );
  return kept.length > 0;
}

/**
 * An answer to no sign-in started here (the provider's portal began it, or it
 * came again) starts one with the provider the answer names: the browser goes
 * back there, and comes back with an answer to it. Null when no organization
 * here has that provider.
 */
export async function restartSaml(db: Db, o: { response: string; publicUrl: string }): Promise<{ url: string; browser: string } | null> {
  const issuer = claimedIssuer(o.response);
  if (!issuer) return null;
  const configs = await db.query<{ organization_id: string }>("SELECT organization_id FROM organization_sso WHERE enabled AND protocol = 'saml' AND issuer = $1", [issuer]);
  if (configs.length !== 1) return null;
  return startSso(db, { organizationId: configs[0]!.organization_id, publicUrl: o.publicUrl });
}

/**
 * Finishes a SAML sign-in: the state must be one this server started less
 * than ten minutes ago, in this browser, with the provider's answer kept for
 * it; the answer is checked, and the person found or created with the teams
 * the rules give them.
 */
export async function finishSaml(db: Db, o: { state: string; browser: string; publicUrl: string }): Promise<{ userId: string }> {
  const expired = () => fail('This sign-in expired or was started in another browser. Start it again.', 'sso.expired');
  if (!o.state || !o.browser) throw expired();
  const started = (
    await db.query<{ browser_hash: string; organization_id: string; nonce: string; response: string | null; created_at: Date | string }>(
      'DELETE FROM sso_states WHERE state_hash = $1 RETURNING browser_hash, organization_id, nonce, response, created_at',
      [sha(o.state)],
    )
  )[0];
  if (!started?.response || Date.now() - new Date(started.created_at).getTime() > SSO_STATE_MINUTES * 60_000) throw expired();
  const a = Buffer.from(sha(o.browser));
  const b = Buffer.from(started.browser_hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw expired();
  const config = await row(db, started.organization_id);
  if (!config?.enabled) throw fail('This organization no longer signs in with single sign-on.', 'sso.off');
  if (config.protocol !== 'saml') throw expired();
  const person = await checkSamlResponse(samlOf(config), {
    publicUrl: o.publicUrl,
    requestId: started.nonce,
    requestedAt: new Date(started.created_at),
    response: started.response,
    groupsAttribute: config.groups_claim,
  });
  return { userId: await provision(db, config, person) };
}

/** The teams the rules give someone with these groups, each with the highest role a rule gives. */
export function teamsFor(rules: SsoRule[], groups: string[]): Map<string, Role> {
  const out = new Map<string, Role>();
  for (const rule of rules) {
    if (rule.group !== '*' && !groups.includes(rule.group)) continue;
    const had = out.get(rule.team);
    if (!had || ROLE_RANK[rule.role] > ROLE_RANK[had]) out.set(rule.team, rule.role);
  }
  return out;
}

/**
 * The person a provider signed in, found by who they are there or by their
 * email, or created when the rules give them a team; then their teams in the
 * organization follow the rules: added, and changed or taken out where the
 * provider gave them. Teams an admin gave are left as they are.
 */
async function provision(db: Db, config: SsoRow, person: SsoPerson): Promise<string> {
  const orgId = config.organization_id;
  const domain = person.email.split('@')[1]!;
  if (!config.domains.includes(domain)) {
    throw fail(`${domain} does not sign in with this organization's provider.`, 'sso.domain', { p1: domain });
  }
  const linked = await db.query<{ user_id: string }>('SELECT user_id FROM user_identities WHERE organization_id = $1 AND subject = $2', [orgId, person.subject]);
  const byEmail = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [person.email]);
  const userId = linked[0]?.user_id ?? byEmail[0]?.id ?? null;
  if (userId) {
    const u = (await db.query<{ is_admin: boolean }>('SELECT is_admin FROM users WHERE id = $1', [userId]))[0];
    if (u?.is_admin) throw fail('Installation admins sign in with their password.', 'sso.installation_admin');
    const elsewhere = await db.query(
      `SELECT 1 FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1 AND t.organization_id <> $2
       UNION ALL SELECT 1 FROM organization_admins a WHERE a.user_id = $1 AND a.organization_id <> $2 LIMIT 1`,
      [userId, orgId],
    );
    if (elsewhere.length) throw fail('You also belong to another organization here, so you sign in with your password.', 'sso.other_organization');
    const deactivated = await db.query('SELECT 1 FROM scim_users WHERE organization_id = $1 AND user_id = $2 AND NOT active', [orgId, userId]);
    if (deactivated.length) throw fail('Your organization’s directory has deactivated your account here.', 'sso.deactivated');
    const other = await db.query<{ subject: string }>('SELECT subject FROM user_identities WHERE organization_id = $1 AND user_id = $2', [orgId, userId]);
    if (other[0] && other[0].subject !== person.subject) {
      throw fail('Your email here belongs to another account of your identity provider. Ask your administrator.', 'sso.linked_elsewhere');
    }
  }
  const wanted = teamsFor(config.rules, person.groups);
  if (!userId && !wanted.size) {
    throw fail('Your organization’s single sign-on gives you no team yet. Ask an organization admin to add you.', 'sso.no_team');
  }

  let created = false;
  const id = await db.transaction(async (tx) => {
    let uid = userId;
    if (!uid) {
      uid = randomUUID();
      await tx.query('INSERT INTO users (id, email, name) VALUES ($1, $2, $3)', [uid, person.email, person.name]);
      created = true;
    }
    await tx.query('INSERT INTO user_identities (organization_id, subject, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [orgId, person.subject, uid]);
    return uid;
  });
  // Someone the organization's directory keeps (SCIM): their teams follow its groups, which may not be the token's
  // (a token without groups, or with other names), so signing in leaves them as the directory set them.
  const directory = userId ? await db.query('SELECT 1 FROM scim_users WHERE organization_id = $1 AND user_id = $2 AND deleted_at IS NULL', [orgId, userId]) : [];
  const changes = { created, ...(directory.length ? { added: [], changed: [], removed: [] } : await applyTeams(db, orgId, id, person.email, wanted)) };
  if (changes.created || changes.added.length || changes.changed.length || changes.removed.length) {
    await audit(db, { organizationId: orgId, teamId: null, actorId: id, action: 'sso.provision', target: person.email, details: changes });
  }
  return id;
}

/**
 * A person's teams in an organization, as its provider or its directory says
 * (wanted: team id → role): added, and changed or taken out where the
 * provider gave them (managed_by 'sso'). Teams an admin gave are left as they
 * are. The team's last lead is not demoted or taken out.
 */
export async function applyTeams(db: Db, orgId: string, userId: string, email: string, wanted: Map<string, Role>): Promise<{ added: string[]; changed: string[]; removed: string[] }> {
  const changes = { added: [] as string[], changed: [] as string[], removed: [] as string[] };
  const names = new Map(
    (await db.query<{ id: string; slug: string; org_slug: string }>('SELECT t.id, t.slug, o.slug AS org_slug FROM teams t JOIN organizations o ON o.id = t.organization_id WHERE o.id = $1', [orgId])).map(
      (t) => [t.id, `${t.org_slug}/${t.slug}`],
    ),
  );
  const id = await db.transaction(async (tx) => {
    const uid = userId;
    const memberships = await tx.query<{ team_id: string; role: Role; managed_by: string | null }>(
      'SELECT m.team_id, m.role, m.managed_by FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1 AND t.organization_id = $2',
      [uid, orgId],
    );
    const have = new Map(memberships.map((m) => [m.team_id, m]));
    for (const [team, role] of wanted) {
      const m = have.get(team);
      if (!m) {
        await tx.query("INSERT INTO team_members (team_id, user_id, role, managed_by) VALUES ($1, $2, $3, 'sso')", [team, uid, role]);
        changes.added.push(`${names.get(team)} (${role})`);
      } else if (m.managed_by === 'sso' && m.role !== role) {
        // A team keeps a lead: the provider does not demote its last one.
        const leads = m.role === 'lead' ? await tx.query("SELECT 1 FROM team_members WHERE team_id = $1 AND role = 'lead'", [team]) : [];
        if (leads.length !== 1) {
          await tx.query('UPDATE team_members SET role = $3 WHERE team_id = $1 AND user_id = $2', [team, uid, role]);
          changes.changed.push(`${names.get(team)} (${role})`);
        }
      }
    }
    return uid;
  });
  // Teams the provider gave that its groups no longer give: taken out as an admin would (tokens, links, deliveries).
  for (const m of await db.query<{ team_id: string }>(
    "SELECT m.team_id FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1 AND t.organization_id = $2 AND m.managed_by = 'sso'",
    [id, orgId],
  )) {
    if (wanted.has(m.team_id)) continue;
    try {
      await removeMember(db, { team: names.get(m.team_id)!, email });
      changes.removed.push(names.get(m.team_id)!);
    } catch (err) {
      // The team's last lead stays until someone else leads it.
      log.warn('sso', 'Kept a membership', { error: errorText(err) });
    }
  }
  return changes;
}
