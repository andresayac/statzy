import { lookup as lookupCallback, type LookupAddress, type LookupAllOptions, type LookupOneOptions } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { UserError } from './errors.js';

/**
 * Addresses people set (a database, an application, an identity provider, a
 * model's API) are reached from the server. None of them may be the machine's
 * own metadata service: on a cloud server it hands out the machine's
 * credentials to whoever asks from it, so reaching it would turn a team lead's
 * or an organization admin's setting into the whole installation's keys.
 *
 * Those services live at link-local addresses (169.254.0.0/16, fe80::/10) and
 * a few known ones. Private networks and this machine stay reachable: that is
 * where databases and local model servers usually are. An installation that
 * hosts organizations it does not trust can close them to requests over HTTP
 * (OUTBOUND_PRIVATE_NETWORKS=off): applications, identity providers and model
 * APIs then reach public addresses only; databases are not affected.
 *
 * An address is checked as written, in every form that means the same place
 * (an IPv4 address inside IPv6, as ::ffff:169.254.169.254 or ::ffff:a9fe:a9fe,
 * or through NAT64), and by what its name resolves to. Requests made with
 * fetch are checked again at every redirect, and their connection goes to
 * the address that was checked: a name that resolves elsewhere a moment later
 * (DNS rebinding) cannot lead the connection to another place.
 */

/** Hosts by name that are metadata services. */
const RESERVED_NAMES = new Set(['metadata.google.internal', 'metadata.goog', 'metadata']);

/** The IPv4 address an IPv6 one carries (mapped, or NAT64), or null. */
function embeddedIpv4(ip: string): string | null {
  const dotted = /^(?:::ffff:|64:ff9b::)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (dotted) return dotted[1]!;
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (!hex) return null;
  const hi = parseInt(hex[1]!, 16);
  const lo = parseInt(hex[2]!, 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** An IP address in one spelling: IPv4 when an IPv6 one carries it, without brackets or zone. Null when it is not one. */
function plainIp(address: string): { ip: string; version: 4 | 6 } | null {
  let ip = address.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (isIP(ip) === 6) {
    const v4 = embeddedIpv4(ip);
    if (!v4) return { ip, version: 6 };
    ip = v4;
  }
  return isIP(ip) === 4 ? { ip, version: 4 } : null;
}

/**
 * Whether an IP address is a metadata service's: link-local, or a cloud's
 * known one (Alibaba's 100.100.100.200, Azure's WireServer 168.63.129.16,
 * Oracle's 192.0.0.192, the IPv6 ones of AWS and Google).
 */
export function reservedAddress(address: string): boolean {
  const a = plainIp(address);
  if (!a) return false;
  if (a.version === 6) return /^fe[89ab][0-9a-f]:/.test(a.ip) || a.ip === 'fd00:ec2::254' || a.ip === 'fd20:ce::254';
  const [x, y] = a.ip.split('.').map(Number);
  return (x === 169 && y === 254) || a.ip === '100.100.100.200' || a.ip === '168.63.129.16' || a.ip === '192.0.0.192';
}

/** Whether an IP address is this machine's, or of a private, shared or unspecified network. */
export function privateAddress(address: string): boolean {
  const a = plainIp(address);
  if (!a) return false;
  if (a.version === 6) return a.ip === '::1' || a.ip === '::' || /^f[cd][0-9a-f]{2}:/.test(a.ip);
  const [x, y] = a.ip.split('.').map(Number) as [number, number];
  return x === 0 || x === 10 || x === 127 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127);
}

/** What requests over HTTP may reach besides the public internet. */
const policy = { privateNetworks: true };

/** OUTBOUND_PRIVATE_NETWORKS: whether applications, identity providers and model APIs may be on this machine or a private network. */
export function setOutboundPolicy(options: { privateNetworks: boolean }): void {
  policy.privateNetworks = options.privateNetworks;
}

/** Whether a request over HTTP may not reach this IP address. */
function closedToHttp(address: string): boolean {
  return reservedAddress(address) || (!policy.privateNetworks && privateAddress(address));
}

/** A host as written, in the other forms drivers and parsers read it as one (2852039166, 0xa9.0xfe.0xa9.0xfe, 169.254.43518), each tested. */
function hostIs(hostname: string, test: (address: string) => boolean): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (test(host)) return true;
  try {
    const parsed = new URL(`http://${host.includes(':') ? `[${host}]` : host}/`).hostname;
    return parsed !== host && test(parsed);
  } catch {
    return false;
  }
}

/** Whether a host, as written, is a metadata service (by name or address). */
export function reservedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return RESERVED_NAMES.has(host) || hostIs(host, reservedAddress);
}

/** The error when a request (or a redirect of one) would reach a metadata service. */
export const reservedError = () =>
  new UserError('That address leads to one reserved for the machine itself, which the platform does not reach.', 'invalid', 'outbound.reserved');

/** The error when a request over HTTP would reach a private network this installation closes. */
const privateError = () =>
  new UserError('That address leads to this machine or a private network, which this installation does not reach over HTTP (OUTBOUND_PRIVATE_NETWORKS).', 'invalid', 'outbound.private');

/** The addresses a name resolves to; none when it does not resolve (it fails later, where it is used). */
async function resolved(host: string): Promise<string[]> {
  if (isIP(host)) return [host];
  try {
    return (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
  } catch {
    return [];
  }
}

/**
 * Refuses a host that is, or whose name resolves to, a metadata service, with
 * the caller's error: a database's. A name that does not resolve passes: it
 * fails later, where it is used, with that error.
 */
export async function checkHost(hostname: string, refuse: () => Error = reservedError): Promise<void> {
  if (reservedHost(hostname)) throw refuse();
  if ((await resolved(hostname.replace(/^\[|\]$/g, ''))).some(reservedAddress)) throw refuse();
}

/**
 * The same for an address reached over HTTP (a URL): an application, an
 * identity provider, a model's API. It also refuses private networks when the
 * installation closes them. One that is not a URL is left to the caller.
 */
export async function checkAddress(url: string | URL, refuse: () => Error = reservedError): Promise<void> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return;
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (reservedHost(host)) throw refuse();
  if (!policy.privateNetworks && (host.toLowerCase() === 'localhost' || hostIs(host, privateAddress))) throw privateError();
  const addresses = await resolved(host);
  if (addresses.some(reservedAddress)) throw refuse();
  if (!policy.privateNetworks && addresses.some(privateAddress)) throw privateError();
}

/**
 * Whether an address reached over HTTP is inside the network: this machine or
 * a private network, by its host as written or by every address its name
 * resolves to. A name that does not resolve counts as inside: it fails where
 * it is used.
 */
export async function insideNetwork(url: string | URL): Promise<boolean> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host.toLowerCase() === 'localhost' || hostIs(host, privateAddress)) return true;
  if (isIP(host)) return false;
  return (await resolved(host)).every(privateAddress);
}

/**
 * Name lookups for the connections outbound requests open: the addresses a
 * name resolves to when the connection is made, each one checked. So the
 * connection goes where the check looked, whatever the name answered before.
 */
export const outboundLookup: LookupFunction = (hostname, options, callback) => {
  const opts: LookupOneOptions | LookupAllOptions = typeof options === 'object' ? options : { family: options };
  const answer = callback as (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
  lookupCallback(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return answer(err, '');
    if (!addresses.length || addresses.some((a) => closedToHttp(a.address))) {
      return answer(Object.assign(new Error(`${hostname} leads to an address the platform does not reach`), { code: 'EADDRNOTALLOWED' }), '');
    }
    if ((opts as LookupAllOptions).all) answer(null, addresses);
    else answer(null, addresses[0]!.address, addresses[0]!.family);
  });
};

/**
 * The answer as the platform's own fetch gives it: code that checks for a
 * Response (the MCP client reads OAuth errors so) finds one, with the address
 * the request ended at.
 */
function asResponse(res: Awaited<ReturnType<typeof undiciFetch>>, url: URL): Response {
  const out = new Response(res.body as ReadableStream | null, { status: res.status, statusText: res.statusText, headers: res.headers as unknown as Headers });
  Object.defineProperty(out, 'url', { value: url.href });
  return out;
}

/** The connections of outbound requests: each to an address checked as it is opened. */
const dispatcher = new Agent({ connect: { lookup: outboundLookup } });

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

/** The headers a redirect to another site keeps: none of them carries a credential. */
const CROSS_SITE_HEADERS = new Set(['accept', 'accept-language', 'content-type', 'user-agent']);

/**
 * fetch for addresses people set. The address is checked before the request
 * and at each redirect, which is followed here (at most five) so that none of
 * them leads to a metadata service, and each connection goes to the address
 * its name resolved to when it was checked again. A redirect whose body cannot
 * be sent again (a stream) comes back as it is. redirect: 'error' and 'manual'
 * keep their meaning.
 */
export async function outboundFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const first = input instanceof Request ? input : null;
  let url = new URL(first ? first.url : input.toString());
  let method = (init.method ?? first?.method ?? 'GET').toUpperCase();
  let body = init.body ?? (first ? first.body : null);
  const mode = init.redirect ?? first?.redirect ?? 'follow';
  const headers = new Headers(init.headers ?? first?.headers);
  const signal = init.signal ?? first?.signal ?? null;
  for (let hop = 0; ; hop++) {
    await checkAddress(url);
    const res = asResponse(
      await undiciFetch(url, {
        ...(init as object),
        method,
        headers,
        body,
        signal,
        redirect: mode === 'follow' ? 'manual' : mode,
        dispatcher,
        ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
        // The platform's fetch types and undici's describe the same objects in two declarations.
      } as unknown as Parameters<typeof undiciFetch>[1]),
      url,
    );
    if (mode !== 'follow' || !REDIRECTS.has(res.status)) return res;
    const location = res.headers.get('location');
    if (!location) return res;
    if (hop >= MAX_REDIRECTS) throw new TypeError('fetch failed: too many redirects');
    // A 303, and a 301 or 302 after a POST, go on as a GET without a body, as browsers do.
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      if (method !== 'HEAD') method = 'GET';
      body = null;
      headers.delete('content-type');
      headers.delete('content-length');
    } else if (body instanceof ReadableStream) {
      return res;
    }
    const next = new URL(location, url);
    // Credentials do not follow a redirect to another site, whatever header carries them (an API's key, a
    // provider's api-key): only headers that describe the request go on.
    if (next.origin !== url.origin) {
      for (const name of [...headers.keys()]) if (!CROSS_SITE_HEADERS.has(name)) headers.delete(name);
    }
    await res.body?.cancel().catch(() => undefined);
    url = next;
  }
}

/**
 * A response's body, read in pieces up to a size: null, and the rest not read,
 * when the server sends more (whatever its content-length said).
 */
export async function bodyWithin(res: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return bytes;
}

/** A response's text, read up to a size in bytes: null when it is larger. */
export async function textWithin(res: Response, maxBytes: number): Promise<string | null> {
  const bytes = await bodyWithin(res, maxBytes);
  return bytes && new TextDecoder('utf-8').decode(bytes);
}
