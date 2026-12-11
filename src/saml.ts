import { randomBytes, X509Certificate } from 'node:crypto';
import { log, errorText } from './log.js';
import { generateServiceProviderMetadata, SAML, SamlStatusError, ValidateInResponseTo, type CacheProvider, type Profile } from '@node-saml/node-saml';
import { isTag, type ChildNode, type Element } from 'domhandler';
import { isEmail, MAX_NAME_LENGTH } from './admin.js';
import { MarkupTooDeep, parseMarkup } from './markup.js';
import { UserError } from './errors.js';
import { outboundFetch, textWithin } from './outbound.js';
import type { ServiceProvider } from './shared/api/access.js';
export type { ServiceProvider } from './shared/api/access.js';

/**
 * Single sign-on with SAML 2.0 (AUT-4), for identity providers that do not
 * speak OpenID Connect, or organizations that set them up with SAML: ADFS,
 * Microsoft Entra ID, Okta, Google Workspace, Keycloak, Shibboleth.
 *
 * The installation is one service provider for every organization: its
 * entity id is the address of its metadata, and the provider posts its answers
 * to one address (the ACS). Each organization names its own provider: its
 * entity id, the address people sign in at (HTTP-Redirect binding) and the
 * certificates it signs with, or the address of its metadata, which says all
 * three.
 *
 * Sign-ins start here (the provider's portal can start one too: it begins
 * again from here). The request is not signed; the answer must be: the
 * response, its assertion or both, with one of the provider's certificates.
 * The answer must name the request this browser started (InResponseTo), this
 * installation as its audience and its recipient, and be within its time
 * window. Encrypted assertions are not supported: the installation has no key
 * of its own to decrypt them.
 */

export const SAML_PREFIX = '/api/auth/sso/saml';
/** Where the provider posts its answer (the Assertion Consumer Service). */
export const SAML_ACS_PATH = `${SAML_PREFIX}/acs`;
/** Where the browser comes next, with the cookie that ties the sign-in to it. */
export const SAML_FINISH_PATH = `${SAML_PREFIX}/finish`;
/** The installation's metadata as a service provider; its address is also its entity id. */
export const SAML_METADATA_PATH = `${SAML_PREFIX}/metadata`;
/** A response larger than this is not one a provider sends for one person. */
export const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_METADATA_BYTES = 1_000_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_CERTIFICATES = 5;
const CLOCK_SKEW_MS = 60_000;

const NAMEID_EMAIL = 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress';
const NAMEID_TRANSIENT = 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient';
const BINDING_REDIRECT = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';

const fail = (message: string, code: string, params?: Record<string, string | number>) => new UserError(message, 'invalid', code, params);

export function serviceProvider(publicUrl: string): ServiceProvider {
  return { entity_id: `${publicUrl}${SAML_METADATA_PATH}`, acs_url: `${publicUrl}${SAML_ACS_PATH}`, metadata_url: `${publicUrl}${SAML_METADATA_PATH}` };
}

/** The installation's metadata as a service provider, for providers that read it (Entra, Okta, Keycloak, ADFS). */
export function serviceProviderMetadata(publicUrl: string): string {
  const sp = serviceProvider(publicUrl);
  return generateServiceProviderMetadata({ issuer: sp.entity_id, callbackUrl: sp.acs_url, identifierFormat: NAMEID_EMAIL, wantAssertionsSigned: true });
}

// ---------------------------------------------------------------- the provider's settings

/** A provider as an organization saves it. */
export interface SamlProvider {
  entityId: string;
  ssoUrl: string;
  /** PEM certificates it signs with: more than one while it changes them. */
  certificates: string[];
}

/** A certificate as an admin sees it: who it names and until when it is valid. */
export interface CertificateInfo {
  subject: string;
  valid_to: string;
  expired: boolean;
}

/** The certificates in a text (PEM blocks, or one certificate's base64 as metadata gives it), as PEM, each one read. */
export function readCertificates(text: string): string[] {
  const blocks = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
  const bare = blocks.length ? [] : [text.replace(/\s+/g, '')].filter(Boolean);
  const pems = [
    ...blocks.map((b) => b.replace(/\r/g, '').trim()),
    ...bare.map((b) => `-----BEGIN CERTIFICATE-----\n${b.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----`),
  ];
  if (!pems.length) throw fail('Paste the provider’s signing certificate (PEM, from -----BEGIN CERTIFICATE----- to -----END CERTIFICATE-----).', 'sso.saml_certificate');
  if (pems.length > MAX_CERTIFICATES) throw fail(`At most ${MAX_CERTIFICATES} certificates.`, 'sso.saml_certificate');
  for (const pem of pems) {
    try {
      new X509Certificate(pem);
    } catch {
      throw fail('A certificate could not be read: paste it whole, from -----BEGIN CERTIFICATE----- to -----END CERTIFICATE-----.', 'sso.saml_certificate');
    }
  }
  return [...new Set(pems)];
}

export function certificateInfo(pem: string): CertificateInfo {
  const cert = new X509Certificate(pem);
  const validTo = new Date(cert.validTo);
  return { subject: cert.subject.replace(/\n/g, ', '), valid_to: validTo.toISOString(), expired: validTo.getTime() < Date.now() };
}

const localName = (e: Element) => e.name.replace(/^.*:/, '');
const text = (e: Element): string =>
  e.children.map((c: ChildNode) => (isTag(c) ? text(c) : 'data' in c && typeof c.data === 'string' ? c.data : '')).join('');

function* elements(nodes: ChildNode[]): Generator<Element> {
  for (const n of nodes) {
    if (!isTag(n)) continue;
    yield n;
    yield* elements(n.children);
  }
}

/**
 * What a provider's metadata says: its entity id, where people sign in
 * (HTTP-Redirect binding) and the certificates it signs with. Read as text:
 * nothing in it is fetched or expanded.
 */
export function readIdpMetadata(xml: string): SamlProvider {
  if (xml.length > MAX_METADATA_BYTES) throw fail('The metadata is too large to be a provider’s.', 'sso.saml_metadata');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw fail('The metadata has a document type declaration, which a provider’s metadata does not need.', 'sso.saml_metadata');
  let doc: ReturnType<typeof parseMarkup>;
  try {
    doc = parseMarkup(xml, { xmlMode: true });
  } catch (err) {
    if (err instanceof MarkupTooDeep) throw fail('The metadata nests its elements far deeper than a provider’s metadata does.', 'sso.saml_metadata');
    throw err;
  }
  // The entity that has the identity provider's descriptor: a federation's file names many entities, and the id must be its own.
  const all = [...elements(doc.children)];
  const idpOf = (e: Element) => e.children.find((c): c is Element => isTag(c) && localName(c) === 'IDPSSODescriptor');
  const entity = all.find((e) => localName(e) === 'EntityDescriptor' && idpOf(e));
  const idp = entity && idpOf(entity);
  if (!entity || !idp) {
    throw fail('This is not a SAML identity provider’s metadata: it has no EntityDescriptor with an IDPSSODescriptor.', 'sso.saml_metadata');
  }
  const inIdp = [...elements(idp.children)];
  const sso = inIdp.find((e) => localName(e) === 'SingleSignOnService' && e.attribs['Binding'] === BINDING_REDIRECT);
  if (!sso?.attribs['Location']) {
    throw fail('The provider’s metadata has no sign-in address with the HTTP-Redirect binding, the one the platform uses.', 'sso.saml_metadata');
  }
  const signing = inIdp
    .filter((e) => localName(e) === 'KeyDescriptor' && (e.attribs['use'] ?? 'signing') === 'signing')
    .flatMap((k) => [...elements(k.children)].filter((e) => localName(e) === 'X509Certificate').map((e) => text(e).replace(/\s+/g, '')))
    .filter(Boolean);
  if (!signing.length) throw fail('The provider’s metadata has no signing certificate.', 'sso.saml_metadata');
  return {
    entityId: entity.attribs['entityID'] ?? '',
    ssoUrl: sso.attribs['Location'],
    certificates: [...new Set(signing.flatMap((c) => readCertificates(c)))],
  };
}

/** Reads a provider's metadata from its address, in time and within a size. */
export async function fetchIdpMetadata(url: URL): Promise<SamlProvider> {
  let res: Response;
  try {
    // Not the machine's metadata service, by its name either.
    res = await outboundFetch(url, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/samlmetadata+xml, application/xml, text/xml' } });
  } catch (err) {
    throw fail(`The identity provider could not be reached (${err instanceof Error ? err.message : String(err)}).`, 'sso.unreachable');
  }
  if (!res.ok) throw fail(`The identity provider answered ${res.status}.`, 'sso.provider_error', { p1: res.status, p2: '' });
  const xml = await textWithin(res, MAX_METADATA_BYTES);
  if (xml === null) throw fail('The metadata is too large to be a provider’s.', 'sso.saml_metadata');
  return readIdpMetadata(xml);
}

// ---------------------------------------------------------------- signing in

/**
 * One request this browser started: the only InResponseTo the answer may
 * name, read as when it was made (the library checks its age), and taken once.
 */
function oneRequest(id: string, madeAt: Date): CacheProvider {
  let open = true;
  const value = madeAt.toISOString();
  const take = async (key: string | null) => {
    if (!open || key !== id) return null;
    open = false;
    return value;
  };
  return {
    saveAsync: async (_key, saved) => ({ value: saved, createdAt: Date.now() }),
    getAsync: async (key) => (open && key === id ? value : null),
    removeAsync: take,
    consumeAsync: take,
  };
}

function client(provider: SamlProvider, publicUrl: string, requestId: string, madeAt = new Date()): SAML {
  const sp = serviceProvider(publicUrl);
  return new SAML({
    idpCert: provider.certificates,
    idpIssuer: provider.entityId,
    entryPoint: provider.ssoUrl,
    issuer: sp.entity_id,
    audience: sp.entity_id,
    callbackUrl: sp.acs_url,
    // Signed response, signed assertion, or both: providers differ, one is enough.
    wantAuthnResponseSigned: false,
    wantAssertionsSigned: false,
    validateInResponseTo: ValidateInResponseTo.always,
    cacheProvider: oneRequest(requestId, madeAt),
    // A request is answered within the ten minutes a sign-in is kept.
    requestIdExpirationPeriodMs: 10 * 60_000,
    generateUniqueId: () => requestId,
    // The request is answered once: the browser's state is deleted when it is.
    rejectReplayedAssertions: false,
    acceptedClockSkewMs: CLOCK_SKEW_MS,
    // Whatever the provider asks for (a password, a second factor, Windows sign-in) is its choice.
    disableRequestedAuthnContext: true,
    identifierFormat: null,
  });
}

/** A new request's id, as SAML wants it (an xs:ID, which does not start with a digit). */
export const newRequestId = () => `_${randomBytes(20).toString('hex')}`;

/** The address of the provider's sign-in page, with the request and the state to come back with. */
export async function samlSignInUrl(provider: SamlProvider, o: { publicUrl: string; requestId: string; relayState: string }): Promise<string> {
  return client(provider, o.publicUrl, o.requestId).getAuthorizeUrlAsync(o.relayState, {});
}

/** What a SAML answer says of the person. */
export interface SamlPerson {
  subject: string;
  email: string;
  name: string;
  groups: string[];
}

const EMAIL_ATTRIBUTES = [
  'email',
  'mail',
  'Email',
  'emailAddress',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  'urn:oid:0.9.2342.19200300.100.1.3',
];
/** Where Microsoft and ADFS put the user name, which is usually the email. */
const UPN_ATTRIBUTES = ['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name', 'upn'];
const NAME_ATTRIBUTES = ['displayName', 'http://schemas.microsoft.com/identity/claims/displayname', 'name', 'cn', 'urn:oid:2.16.840.1.113730.3.1.241'];
const GIVEN_ATTRIBUTES = ['givenName', 'firstName', 'first_name', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname', 'urn:oid:2.5.4.42'];
const FAMILY_ATTRIBUTES = ['sn', 'surname', 'lastName', 'last_name', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname', 'urn:oid:2.5.4.4'];

/** An attribute's values, as strings. */
function values(profile: Profile, name: string): string[] {
  const attributes = (profile['attributes'] && typeof profile['attributes'] === 'object' ? profile['attributes'] : {}) as Record<string, unknown>;
  const raw = Object.hasOwn(profile, name) ? profile[name] : attributes[name];
  return (Array.isArray(raw) ? raw : [raw]).filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean);
}

const first = (profile: Profile, names: string[]) => names.flatMap((n) => values(profile, n))[0] ?? '';

/**
 * The person a checked answer names: their email (an email attribute, a
 * NameID that is one, or a user name that is one), their name and their groups.
 * Who they are at the provider is their NameID, or their email when the
 * provider gives a new one each time (transient).
 */
export function samlPersonOf(profile: Profile, groupsAttribute: string): SamlPerson {
  const nameId = (profile.nameID ?? '').trim();
  if (!nameId) throw fail('The identity provider did not say who signed in.', 'sso.bad_token');
  const candidates = [...EMAIL_ATTRIBUTES.flatMap((n) => values(profile, n)), nameId, ...UPN_ATTRIBUTES.flatMap((n) => values(profile, n))];
  const email = candidates.map((e) => e.toLowerCase()).find(isEmail) ?? '';
  if (!email) throw fail('The identity provider did not give your email. Ask your administrator to send the email as an attribute, or as the NameID.', 'sso.no_email');
  const given = first(profile, GIVEN_ATTRIBUTES);
  const family = first(profile, FAMILY_ATTRIBUTES);
  const display = NAME_ATTRIBUTES.flatMap((n) => values(profile, n)).find((v) => !isEmail(v.toLowerCase())) ?? '';
  const name = (display || [given, family].filter(Boolean).join(' ') || email.split('@')[0]!).slice(0, MAX_NAME_LENGTH);
  const subject = profile.nameIDFormat === NAMEID_TRANSIENT ? `email:${email}` : nameId;
  return { subject, email, name, groups: values(profile, groupsAttribute) };
}

/**
 * Checks a provider's answer to the request this browser started: signed
 * with one of its certificates, from its entity id, for this installation,
 * in time, answering that request. Returns the person it names.
 */
export async function checkSamlResponse(
  provider: SamlProvider,
  o: { publicUrl: string; requestId: string; requestedAt: Date; response: string; groupsAttribute: string },
): Promise<SamlPerson> {
  let profile: Profile | null;
  try {
    ({ profile } = await client(provider, o.publicUrl, o.requestId, o.requestedAt).validatePostResponseAsync({ SAMLResponse: o.response }));
  } catch (err) {
    if (err instanceof SamlStatusError) {
      // The provider answered, but did not sign the person in (they cancelled, or it refused them).
      log.warn('sso', 'The SAML provider did not sign someone in', { status: err.xmlStatus.slice(0, 300) });
      throw fail('The identity provider did not sign you in.', /RequestDenied|AuthnFailed|NoPassive/.test(err.xmlStatus) ? 'sso.denied' : 'sso.provider_error', { p1: 0, p2: '' });
    }
    log.warn('sso', 'A SAML answer was refused', { error: errorText(err) });
    throw fail('The identity provider’s answer could not be checked, so you were not signed in. Try again; if it fails again, tell your administrator.', 'sso.bad_token');
  }
  if (!profile) throw fail('The identity provider’s answer did not sign anyone in.', 'sso.bad_token');
  return samlPersonOf(profile, o.groupsAttribute);
}

/**
 * The issuer an answer says it comes from, unchecked: only to start again a
 * sign-in its provider began. Anyone can post an answer, signed in or not: one
 * that nests deeper than any provider's names no issuer, read no further.
 */
export function claimedIssuer(response: string): string {
  let xml: string;
  try {
    xml = Buffer.from(response, 'base64').toString('utf8');
  } catch {
    return '';
  }
  if (xml.length > MAX_RESPONSE_BYTES * 2) return '';
  let doc: ReturnType<typeof parseMarkup>;
  try {
    doc = parseMarkup(xml, { xmlMode: true });
  } catch (err) {
    if (err instanceof MarkupTooDeep) return '';
    throw err;
  }
  const issuer = [...elements(doc.children)].find((e) => localName(e) === 'Issuer');
  return issuer ? text(issuer).trim().slice(0, 500) : '';
}
