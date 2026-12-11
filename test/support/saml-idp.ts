import { createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { SignedXml } from 'xml-crypto';

/**
 * A SAML identity provider for the tests: its own key and self-signed
 * certificate (made here, so no key is kept in the repository), its metadata,
 * and answers signed the ways real providers sign them.
 */

// ---------------------------------------------------------------- a certificate, in DER

const length = (n: number) => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag: number, content: Buffer) => Buffer.concat([Buffer.from([tag]), length(content.length), content]);
const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
const integer = (bytes: Buffer) => tlv(0x02, bytes[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
const oid = (dotted: string) => {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [a! * 40 + b!];
  for (const n of rest) {
    const part: number[] = [];
    for (let v = n; ; v = Math.floor(v / 128)) {
      part.unshift((v % 128) | (part.length ? 0x80 : 0));
      if (v < 128) break;
    }
    out.push(...part);
  }
  return tlv(0x06, Buffer.from(out));
};
const time = (d: Date) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const SHA256_RSA = seq(oid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));

/** A self-signed X.509 certificate for a key pair, as PEM. */
export function selfSigned(keys: { publicKey: KeyObject; privateKey: KeyObject }, name: string, days = 365, from = new Date(Date.now() - 86_400_000)): string {
  const dn = seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(name)))));
  const serial = randomBytes(8);
  // Positive and never led by a zero byte: DER wants the shortest form, and OpenSSL refuses the other ("illegal padding") about once in 256.
  serial[0] = (serial[0]! & 0x7f) || 1;
  const tbs = seq(
    tlv(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    SHA256_RSA,
    dn,
    seq(time(from), time(new Date(from.getTime() + days * 86_400_000))),
    dn,
    keys.publicKey.export({ type: 'spki', format: 'der' }),
  );
  const der = seq(tbs, SHA256_RSA, tlv(0x03, Buffer.concat([Buffer.from([0]), sign('sha256', tbs, keys.privateKey)])));
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
}

const body = (pem: string) => pem.replace(/-----[^-]+-----|\s+/g, '');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const instant = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString().replace(/\.\d{3}Z$/, 'Z');

export interface Answer {
  /** The request it answers; leave out for one the provider started. */
  inResponseTo?: string | undefined;
  audience: string;
  acs: string;
  nameId: string;
  nameIdFormat?: string;
  attributes?: Record<string, string | string[]>;
  /** What is signed: the assertion (Entra, ADFS), the response (Keycloak) or both (Okta). */
  sign?: 'assertion' | 'response' | 'both' | 'none';
  /** Signed with another key than the provider's. */
  otherKey?: boolean;
  /** Minutes the assertion stays valid; negative for one already past. */
  minutes?: number;
  issuer?: string;
  /** A failed status (urn:oasis:names:tc:SAML:2.0:status:AuthnFailed…), with no assertion. */
  status?: string;
}

export class SamlIdp {
  readonly keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  readonly other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  readonly certificate: string;
  readonly entityId: string;
  readonly ssoUrl: string;

  constructor(base = 'http://127.0.0.1:1', name = 'Test IdP') {
    this.entityId = `${base}/realms/test`;
    this.ssoUrl = `${base}/realms/test/protocol/saml`;
    this.certificate = selfSigned(this.keys, name);
  }

  /** Its metadata, as providers publish it. */
  metadata(o: { certificates?: string[]; withoutRedirect?: boolean } = {}): string {
    const certs = (o.certificates ?? [this.certificate])
      .map((c) => `<md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${body(c)}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>`)
      .join('');
    const binding = o.withoutRedirect ? 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST' : 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
    return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${esc(this.entityId)}">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    ${certs}
    <md:KeyDescriptor use="encryption"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>not-a-signing-key</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:SingleSignOnService Binding="${binding}" Location="${esc(this.ssoUrl)}"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;
  }

  /** The request a sign-in address carries: its id, where it wants the answer, and its RelayState. */
  static request(url: string): { id: string; acs: string; destination: string; issuer: string; relayState: string; xml: string } {
    const u = new URL(url);
    const xml = inflateRawSync(Buffer.from(u.searchParams.get('SAMLRequest') ?? '', 'base64')).toString('utf8');
    const attr = (name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(xml)?.[1] ?? '';
    return {
      id: attr('ID'),
      acs: attr('AssertionConsumerServiceURL'),
      destination: attr('Destination'),
      issuer: /<saml:Issuer[^>]*>([^<]*)</.exec(xml)?.[1] ?? '',
      relayState: u.searchParams.get('RelayState') ?? '',
      xml,
    };
  }

  /** An answer, as base64 for the SAMLResponse field. */
  answer(a: Answer): string {
    const issuer = esc(a.issuer ?? this.entityId);
    const minutes = a.minutes ?? 5;
    const irt = a.inResponseTo ? ` InResponseTo="${esc(a.inResponseTo)}"` : '';
    const attributes = Object.entries(a.attributes ?? {})
      .map(
        ([name, value]) =>
          `<saml:Attribute Name="${esc(name)}">${(Array.isArray(value) ? value : [value]).map((v) => `<saml:AttributeValue>${esc(v)}</saml:AttributeValue>`).join('')}</saml:Attribute>`,
      )
      .join('');
    const assertion = a.status
      ? ''
      : `<saml:Assertion ID="_a${randomBytes(10).toString('hex')}" Version="2.0" IssueInstant="${instant()}">
    <saml:Issuer>${issuer}</saml:Issuer>
    <saml:Subject>
      <saml:NameID Format="${esc(a.nameIdFormat ?? 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress')}">${esc(a.nameId)}</saml:NameID>
      <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
        <saml:SubjectConfirmationData${irt} NotOnOrAfter="${instant(minutes * 60_000)}" Recipient="${esc(a.acs)}"/>
      </saml:SubjectConfirmation>
    </saml:Subject>
    <saml:Conditions NotBefore="${instant(-60_000 + Math.min(0, minutes * 60_000 * 2))}" NotOnOrAfter="${instant(minutes * 60_000)}">
      <saml:AudienceRestriction><saml:Audience>${esc(a.audience)}</saml:Audience></saml:AudienceRestriction>
    </saml:Conditions>
    <saml:AuthnStatement AuthnInstant="${instant()}" SessionIndex="_s1"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>
    <saml:AttributeStatement>${attributes}</saml:AttributeStatement>
  </saml:Assertion>`;
    const status = a.status
      ? `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Responder"><samlp:StatusCode Value="${esc(a.status)}"/></samlp:StatusCode></samlp:Status>`
      : '<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>';
    let xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${randomBytes(10).toString('hex')}" Version="2.0" IssueInstant="${instant()}" Destination="${esc(a.acs)}"${irt}>
  <saml:Issuer>${issuer}</saml:Issuer>
  ${status}
  ${assertion}
</samlp:Response>`;
    const how = a.status ? 'response' : (a.sign ?? 'assertion');
    const key = createPrivateKey((a.otherKey ? this.other : this.keys).privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const signAt = (xpath: string, after: string) => {
      const sig = new SignedXml({
        privateKey: key.export({ type: 'pkcs8', format: 'pem' }),
        publicCert: this.certificate,
        signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
        canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
      });
      sig.addReference({
        xpath,
        transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'],
        digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
      });
      sig.computeSignature(xml, { location: { reference: after, action: 'after' } });
      xml = sig.getSignedXml();
    };
    if (how === 'assertion' || how === 'both') signAt("//*[local-name(.)='Assertion']", "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']");
    if (how === 'response' || how === 'both') signAt("/*[local-name(.)='Response']", "/*[local-name(.)='Response']/*[local-name(.)='Issuer']");
    return Buffer.from(xml, 'utf8').toString('base64');
  }
}
