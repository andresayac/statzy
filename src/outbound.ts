import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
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
 * where databases and local model servers usually are.
 *
 * An address is checked as written, in every form that means the same place
 * (an IPv4 address inside IPv6, as ::ffff:169.254.169.254 or ::ffff:a9fe:a9fe,
 * or through NAT64), and by what its name resolves to. Requests made with
 * fetch are checked again at every redirect.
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

/** Whether an IP address is a metadata service's: link-local, or a cloud's known one. */
export function reservedAddress(address: string): boolean {
  let ip = address.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (isIP(ip) === 6) {
    const v4 = embeddedIpv4(ip);
    if (!v4) return /^fe[89ab][0-9a-f]:/.test(ip) || ip === 'fd00:ec2::254';
    ip = v4;
  }
  if (isIP(ip) !== 4) return false;
  const [a, b] = ip.split('.').map(Number);
  // Link-local (AWS, Azure, Google, Oracle, DigitalOcean…), and Alibaba Cloud's.
  return (a === 169 && b === 254) || ip === '100.100.100.200';
}

/** Whether a host, as written, is a metadata service (by name or address). */
export function reservedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (RESERVED_NAMES.has(host) || reservedAddress(host)) return true;
  // Addresses of other schemes (postgres://, mysql://) keep forms that the web's parser rewrites and that
  // drivers still resolve as one: 2852039166, 0xa9.0xfe.0xa9.0xfe, 169.254.43518. Read them as it does.
  try {
    const parsed = new URL(`http://${host.includes(':') ? `[${host}]` : host}/`).hostname;
    return parsed !== host && reservedAddress(parsed);
  } catch {
    return false;
  }
}

/** The error when a request (or a redirect of one) would reach a metadata service. */
export const reservedError = () =>
  new UserError('That address leads to one reserved for the machine itself, which the platform does not reach.', 'invalid', 'outbound.reserved');

/**
 * Refuses a host that is, or whose name resolves to, a metadata service, with
 * the caller's error. A name that does not resolve passes: it fails later,
 * where it is used, with that error.
 */
export async function checkHost(hostname: string, refuse: () => Error = reservedError): Promise<void> {
  if (reservedHost(hostname)) throw refuse();
  const host = hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return;
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    return;
  }
  if (addresses.some((a) => reservedAddress(a.address))) throw refuse();
}

/** The same for an address (a URL). One that is not a URL is left to the caller. */
export async function checkAddress(url: string | URL, refuse: () => Error = reservedError): Promise<void> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return;
  }
  await checkHost(u.hostname, refuse);
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

/**
 * fetch for addresses people set. The address is checked before the request
 * and at each redirect, which is followed here (at most five) so that none of
 * them leads to a metadata service. A redirect whose body cannot be sent again
 * (a stream) comes back as it is. redirect: 'error' and 'manual' keep their
 * meaning.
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
    const res = await fetch(url, { ...init, method, headers, body, signal, redirect: mode === 'follow' ? 'manual' : mode, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) } as RequestInit);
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
    // Credentials do not follow a redirect to another site.
    if (next.origin !== url.origin) {
      headers.delete('authorization');
      headers.delete('cookie');
    }
    await res.body?.cancel().catch(() => undefined);
    url = next;
  }
}
